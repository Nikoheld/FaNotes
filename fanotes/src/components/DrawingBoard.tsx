import {
  Blend,
  Box,
  Calculator,
  ChartSpline,
  Compass,
  Layers,
  PencilRuler,
  Eye,
  EyeOff,
  Crosshair,
  Copy,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Eraser,
  Circle,
  Spline,
  FileInput,
  Highlighter,
  GripVertical,
  Hand,
  Lasso,
  MoreHorizontal,
  LoaderCircle,
  ListChecks,
  ListCollapse,
  ListTree,
  Brush,
  Diameter,
  Paintbrush,
  PaintBucket,
  Palette,
  PenLine,
  RotateCcw,
  RotateCw,
  Ruler,
  Save,
  ScanSearch,
  Shapes,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Triangle,
  Type,
  X,
} from 'lucide-react'
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  forwardRef,
  memo,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import { useToolbarSurface } from '../lib/toolbar/layout'
import { ConversionAiLine } from './ConversionAiLine'
import { ConversionLeftOut, type ConversionExtras } from './ConversionLeftOut'
import { ToolbarMenu } from './ToolbarMenu'
import type { LiveNote } from '../lib/collab/liveNotes'
import type { InsertedNoteText } from '../lib/insertedText'
import { isModalOpen } from '../lib/keyboardContext'
import type { InkRemoteChange, LiveInk } from '../lib/collab/liveInk'
import { offPage, pageAround, pageFrameOf, pairStrokes, pdfFrame, placeStroke, signature, type PageFrame } from '../../electron/inkStrokeMatch.mjs'
import { reviveSanitizedStroke } from '../lib/liveInkRevive'
import { BASE_CATALOG } from '../../../src/data/catalog'
import type {
  AutomaticRecognitionResult,
  RecognitionToken,
} from '../../../src/lib/recognition'
import type { Stroke, StrokePoint } from '../../../src/types'
import type { AppSettings, DrawingAsset, PackedInk, PaperStyle } from '../types'
import { PAPER_STYLES, drawPaperBackground } from '../lib/paperStyles'
import { MARKER_BRUSH, brushHasKeepColor, inkColorForBrush } from '../lib/inkOptionSurface'
import { FILL_RASTER_POLICY, findFillTwoPass, fillCellsToSheet, insertFillStroke, type FillWindow } from '../lib/inkFillInsert'
import { getConstructionView, setConstructionView, subscribeConstructionView } from '../lib/inkConstruction'
import {
  addLayer,
  applyLayerView,
  assignStrokesToLayer,
  constructionLayerFields,
  countStrokesPerLayer,
  defaultConstructionLayer,
  DEFAULT_CONSTRUCTION_LAYER_ID,
  dropLayerStrokes,
  eraseSkippingProtected,
  layerIdOfStroke,
  layersProtectAnything,
  layerVisibility,
  moveLayer,
  neighbourLayerId,
  patchLayer,
  readConstructionLayers,
  readLayerView,
  reconcileConstructionLayers,
  removeLayer,
  selectableIndexes,
  setAllVisible,
  strokeIsProtected,
  writeLayerView,
  type ConstructionLayer,
} from '../lib/constructionLayers'
import { registerConstructionCommands } from '../lib/constructionCommands'
import { inkAreaText, paintInkArea } from '../lib/areaCapture/inkArea'
import { registerAreaSource } from '../lib/areaCapture/sources'
import { activateConstructionBoard, placementBlock, registerConstructionBoard, type ConstructionBoard, type PlacementResult } from '../lib/aiConstruct/bridge'
import type { ConstructionDrawing } from '../lib/aiConstruct/drawing'
import { AI_CONSTRUCTION_LAYER_NAME, constructionInk, drawingExtent } from '../lib/aiConstruct/ink'
import { AiConstructionGhost } from './AiConstructionGhost'
import { ConstructionLayersPanel, layerLabel } from './ConstructionLayersPanel'
import { midpointMarkSegments, midpointMarkWidth, midpointOf, snapMidpointTap } from '../lib/inkMidpoint'
import { ART_COLOR_CHOICES, PEN_COLOR_CHOICES, QUICK_ART_COLOR_CHOICES, migratePenColor, migrateRecentColors } from '../lib/inkPalette'
import { mountPenPointer } from '../lib/penPointer'
import { clampPaperSquareMm, paperSquareStyleMm } from '../lib/paperSquare'
import { beautifyInk, beautifyPaperStep, blendStrokePoints, isBeautifyCandidate, normalizeBeautifyStrength } from '../lib/inkBeautify'
import { pdfFromRgbaPages, type CanvasPdfPage } from '../lib/canvasPdf'
import type { NoteExportOptions } from '../lib/noteExport/types'
import type { WorksheetExportItem } from '../lib/noteExport/worksheetExport'
import type { PdfNoteMarksSnapshot } from '../lib/noteExport/pdfNote'
import { releaseClosedCanvases } from '../lib/canvasRelease'
import { rasterizePaperLayers, scrollPaperTo, waitForPaperPaint } from '../lib/canvasSnapshot'
import { strokeDurationMs, strokeLengthMm, summarizeInkStrokes, type InkStrokeActivity, type InkSummary } from '../lib/pageStats'
import { TextToHandwritingDialog } from './TextToHandwritingDialog'
import { PenQuickMenu } from './PenQuickMenu'
import { effectivePointerType, effectivePressure, isPenNearPalmWindow } from '../lib/penDevice'
import {
  PEN_TIP_MASK,
  quickMenuChordOnDown,
  quickMenuChordOnMove,
  type QuickMenuPanState,
} from '../lib/penQuickMenu'
import type {
  RecognitionResources,
} from '../lib/handwritingDb'
import { hasTrainedSamples } from '../lib/trainedSamplesProbe'
import { decodeInkHistory, encodePersistedInkHistory, pushInkUndoStep, type EncodedInkHistory } from '../lib/inkHistory'
import { fittingInkHistory, inkStrokeMark, withFittingInkHistory, withInkHistoryMark } from '../../electron/inkHistoryMark.mjs'
import { carryStepEntries } from '../lib/inkStepCarry'
import { expandPackedInk, expandPackedStroke, frameBudgetOpen, INK_OPEN_ONE_PASS_POINTS, inkPageIsHeavy, packedInkPoints } from '../lib/packedInk'
import { inkStrokeAllowsShapeSnap, shapeSnapAllowsLiveSample, shapeSnapProfile } from '../lib/shapeSnap'
import { snapOrTidy } from '../lib/strokeTidy'
import { followLineSample, keepFollowOnLine, lineFollowPoints, startLineFollow, type LineFollow } from '../lib/lineFollow'
import {
  PAPER_ZOOM_GESTURE_SETTLE_MS,
  VIEW_ROTATE_STEP,
  applyPaperViewToElements,
  applyPaperZoomStayPut,
  clampViewZoom,
  clearPaperViewFromElements,
  normalizeRotation,
  readSharedZoomSpeed,
  readUsedSheetZoom,
  resolvePaperViewTarget,
  resolvePaperZoomScroller,
  zoomFactorFromWheel,
  zoomStepFromSpeed,
  paperSidewaysPanHeld,
} from '../lib/paperView'
import { PaperZoomPercent, usePaperViewController } from './PaperView'
import { getHandwritingTrainingSampleCount } from '../lib/handwritingDbSummary'
import { MathCorrectionPopover, MathSolverPopover } from './MathPopovers'
import { changedMathTokenRect } from '../lib/mathCorrectionLayout'
import { groupMathInkLines, selectMathInkAtPoint } from '../lib/mathInkSelection'
import type { MathCheckResult } from '../lib/mathChecker'
import { inspectMathInputSyntax } from '../lib/mathSolverInput'
import {
  assessNeuralTextModeCandidate,
  hasDecisiveMathLayout,
  readsAsProse,
} from '../lib/recognitionModeSelection'
import type { MathSolverAction, MathSolverResult } from '../lib/mathSolver'
import { readsAsSteps } from '../lib/inkFormula'
import { polishRecognizedText } from '../lib/recognitionPolish'
import type { InkInclude, InkRecognitionResult } from '../lib/inkRecognition'
import { ConversionTokenStrip } from './ConversionTokenStrip'
import { createRecognitionGate, RecognitionCancelled } from '../lib/recognitionGate'
import { correctInkToken, inkRecognitionTokens, inkTokensText, isInkLabelId, isInkToken } from '../lib/inkTokens'
import { pickedCardTexts, placePickedCharacter } from '../lib/pickedCharacter'

/** Recognition test mode: set `localStorage.fanotesInkDebug = '1'` to log per-line diagnostics. */
const inkRecognitionDebugEnabled = () => {
  try {
    return globalThis.localStorage?.getItem('fanotesInkDebug') === '1'
  } catch {
    return false
  }
}

const logInkRecognitionDiagnostics = (result: InkRecognitionResult) => {
  if (!inkRecognitionDebugEnabled()) return
  console.groupCollapsed(`FaNotes-Stifterkennung · ${result.engine} ${result.modelVersion}${result.personalized ? ' · personalisiert' : ''} · ${Math.round(result.timings.totalMs)} ms`)
  result.lines.forEach((line, index) => {
    console.log(`Zeile ${index + 1} [${line.language}, ${line.confidence}%]: ${JSON.stringify(line.text)}`, {
      greedy: line.greedyText,
      alternatives: line.alternatives,
      knownWords: `${line.knownWords}/${line.words}`,
      inferenceMs: line.debug?.inferenceMs,
      decodeMs: line.debug?.decodeMs,
    })
  })
  console.groupEnd()
}
import { formatPenWidth, penWidthShown, penWidthStored } from '../lib/penWidthScale'
import { brushWidthPresets, cycleInkColor, ERASER_SIZE_PRESETS, PEN_WIDTH_FINE_STEP, PEN_WIDTH_MAX, PEN_WIDTH_MIN, stepBrushWidth, stepEraserSize, stepPenWidth } from '../lib/penShortcuts'
import { translateUiText, uiText } from '../i18n'
import { aiAskAvailable, askAiAboutInk, renderInkSelectionImage, subscribeAiAskAvailable } from '../lib/aiAskInk'
import { publishSectionPictures, publishSectionTextFields, readSheetPictures, SHEET_ORIGIN_GROW_EVENT, sheetMayGrowLeft, sheetPictureUnitPx } from '../lib/sheetImage'
import { clampProxyShift, createInkDragProxy, type InkDragProxy } from '../lib/inkDragProxy'
import { isTap, strokeAtTap, tapReach, type TapView } from '../lib/inkTap'
import { appendLoopPoint, loopIsDrawable, strokesTouchingLasso, type LassoPoint } from '../lib/inkLasso'
import { inkStampExtent, stampFactorRange } from '../lib/inkStamp'
import { MarginTranscript } from './MarginTranscript'
import { canReadPages, usePageReading } from './usePageReading'
import { inkReadingKey } from '../lib/pageReadingKey'
import { addPersonalWord } from '../lib/spellingSuggest'
import { replaceTranscriptWord } from '../lib/marginTranscript'
import {
  bandStrokeIndexes,
  hasUnpositionedTranscriptLines,
  mergeTranscriptRun,
  planTranscriptRun,
  transcriptAfterConversion,
  type ConversionReading,
  type TranscriptEntry,
} from '../lib/transcriptUpdate'
import { detectScribbleErase } from '../lib/scribbleErase'
import { mayCommitStrokeToBitmap, mayWipeLiveInk, mayWipeLiveInkAfterRedraw } from '../lib/liveInkHandoff'
import {
  createInkBufferHolder,
  inkContextUsable,
  keepsInkPaintJob,
  prepareInkBuffer,
  stepInkRepaint,
  swapInkBuffer,
  type InkBufferHolder,
  type InkRepaintHost,
  type InkSliceResult,
} from '../lib/inkRepaintJob'
import {
  applyInkNoticeOp,
  inkNoticeAutoClearDelayMs,
} from '../lib/inkNotice'
import { isBriefHint } from '../lib/briefHint'
import { BUG_REPORT_PEN_SAMPLE_MS, buildPenDiagnosticEvent, diagnosticLog } from '../lib/bugReport'
import { recordPenLatency } from '../lib/diagnosticsClient'
import { boundsOfInkIndexes, clampInkSelectionShift, copyInkSelection, INK_SELECT_HANDLES, inkAngleAt, inkEditUndoSnapshot, inkSelectHandleCursor, isInkSelectHandle, moveInkSelection, normalizeInkAngle, padInkRect, planInkRotation, resizeInkRect, resizeInkSelection, rotateInkSelection, tightBoundsOfInkIndexes, type InkSelectHandle, type InkSelectResize, type InkSelectRotation } from '../lib/inkSelect'
import { holdInk, type HeldInk } from '../lib/heldInk'
import { isPenKeyFromList } from '../lib/penKeysFromList'
import { beginWithoutInk } from '../lib/inkNote'
import { isAnotherNote, newPageKey, pageSetAside } from '../lib/unsavedInk'
import type { ApartWhy } from '../lib/inkStore'
import { holdInkClip, INK_CLIP_TYPE, inkClipOnPage, selectionAfterStep } from '../lib/inkClipboard'
import { followPointerAngle, normalizeTurnSnap, pickTurnAngle, shownTurnAngle, type TurnDetent } from '../lib/inkTurnAngle'
import { SelectionBar } from './SelectionBar'
import { bumpInkGeometryEpoch, strokePointBounds } from '../lib/strokeBounds'
import {
  bottomOfStrokes,
  inkAbsoluteBounds,
  isShortTapStroke,
  liveInkRectsTouch,
  liveInkSegmentBox,
  median,
  selectionBetween,
  strokeCenterY,
  strokeTextureSeed,
  stampStrokeBase,
  strokeIntersectsSelection,
  unionLiveInkRect,
  type LiveInkRect,
  type SelectionRect as BoardSelectionRect,
  type StampInk,
} from '../lib/inkBoardMath'
import {
  measurePdfSheetFrame,
  pdfSheetLayoutOf,
  pdfSheetLayoutRecord,
  pdfSheetMap,
  pdfSheetScale,
  samePdfSheetFrame,
  savedPdfSheetFrame,
  type PdfSheetFrame,
  type PdfSheetLayoutRecord,
} from '../lib/pdfInkSheet'
import { drawingDocumentJson, savedStrokeMark, warmStrokeJsonWhenIdle } from '../lib/drawingJson'
import { applyStrokeErase, applyToolErase, type EraserMode } from '../lib/toolErase'
import { holdWasFreeze, inkSampleTime } from '../lib/shapeHold'
import {
  inkPointerSessionFromSample,
  isPalmBesidePen,
  resolveInkFinishSample,
  shouldAllowNewInkPointer,
  shouldHardEndInkPointerSession,
  touchInkPointerSession,
  type InkPointerSessionSnapshot,
} from '../lib/inkPointerSession'
import {
  acceptUsableInkClient,
  collectPreviewInkPoints,
  inkPointOnWriteSurface,
  mapClientToPaperPoint,
  resolveInkPointerDown,
} from '../lib/inkSampleMap'
import { bitmapPatchesTouch, clearMarkerCoverageRect, createMarkerCoverage, decideCommittedEraseHole, drawInkStroke as paintInkStroke, eraseInkKeepingNoteText, FILL_BRUSH, inkBudgetSliceClearsBitmap, inkStrokeIsTranslucent, inkStrokeNeedsMarkerCoverage, inkStrokePaintMargin, shiftMarkerCoverage, strokeBitmapPatch, unionBitmapPatch, type BitmapPatch, type InkPaintOptions, type MarkerCoverage } from '../lib/inkStrokePaint'
import { paperNoteTextOf } from '../lib/noteTextStay'
import { liveTranslucentCanGrow, paintGrowingTranslucentStroke, type LiveTranslucentSession } from '../lib/liveTranslucentInk'
import { PointCanvasPanel } from './PointCanvasPanel'
import { emptyPointDrawing, pointDrawingIsEmpty, pointDrawingPolylines, switchPointGrid, tapDot, undoDot, type GridDot, type PointDrawing, type PointDrawingStash, type PointGridKind, type PointPenState } from '../lib/pointCanvas'
import { MATH_FIGURES, FIGURE_LINE_MAX, FIGURE_LINE_MIN, FIGURE_LINE_STEP, clampFigureLineWidth, clampFigureParams, defaultFigureParams, figureLineWidthForSize, isMathFigureId, mathFigurePaths, type MathFigureGroup, type MathFigureId, type MathFigureParam } from '../lib/mathFigures'
import {
  DEFAULT_GRAPH_EXPRESSION,
  DEFAULT_GRAPH_X_MAX,
  DEFAULT_GRAPH_X_MIN,
  GRAPH_PRESETS,
  functionGraphPaths,
  readFunctionGraphStamp,
  type FunctionGraphStamp,
} from '../lib/functionGraph'
import { LASER_COLORS, createLaserPointer, laserColorById, loadLaserColorId, saveLaserColorId, type LaserPoint } from '../lib/laserPointer'
import { loadToolMemory, saveToolMemory } from '../lib/toolMemory'
import {
  INLINE_INK_ACTIVE_CLASS,
  INK_TOOLBAR_SLOT_ID,
  FULL_INK_WINDOW,
  inkWindowLayoutStyle,
  inkWindowSpan,
  isFullInkWindow,
  liveInkSliceLayoutStyle,
  markdownNoteInkOverlaySize,
  pdfOverlayPointFromClient,
  pdfOverlayInkNeedsCatchUp,
  pdfOverlaySourceHeight,
  liveInkToolbarHost,
  portalInkToolbar,
  resolveInkToolbarHost,
  shouldSyncPdfOverlaySource,
} from '../lib/pdfInkHit'
import {
  type AuthoredInkSave,
  drawingChromeFromHit,
  drawingLoadStep,
  inkDocumentIsOwnSave,
  inkPagePersists,
  inkSaveBlocked,
  inkStrokesAfterSlowLoad,
  isDrawingInkSurfaceTarget,
  overlayGlobalPointerLockOn,
  overlayHitEnabled,
  overlayInert,
} from '../lib/overlayInteract'
import { strokesAfterRemoteJson } from '../lib/sync/shareEdit'
import {
  type InkLayoutBox,
  type InkLayoutPoint,
  type InkWindowLayout,
  type LiveInkSlice,
  INK_WINDOW_GUARD_VIEWPORTS,
  inkBandWindow,
  inkWindowGuardHit,
  inkWindowNeedsMove,
  inkWindowShift,
  liveInkWindowHolds,
  measureVisibleInkBox,
  placeInkWindow,
  placeLiveInkWindow,
  planInkWindow,
  planLiveInkWindow,
  sameLiveInkSlice,
} from '../lib/inkWindowPlan'
import { mapClientToSheet } from '../lib/paperCanvas'
import { watchPointerLift } from '../lib/tapLift'
import { autosaveDelayMs, autosaveWaitsForStroke } from '../lib/inkAutosave'
import { noteMoveTurn } from '../lib/noteMoves'
import { inkAfterPause, isPalmBesidePause, pausedInkPointer, penRestsOn, type PausedInkPointer } from '../lib/inkPointerSession'
import {
  fingerPanReleaseVelocity,
  pushFingerPanSample,
  stepFingerPanFling,
  type FingerPanSample,
} from '../lib/fingerPanFling'
import {
  applyPenUpInkCleanup,
  applyWheelInkPolicy,
  keepGotPointerCaptureId,
  POST_PEN_IGNORE_MS,
  shouldFingerPanInPenOnly,
  shouldIgnoreUnmappedPointerAfterPen,
  shouldRejectNonPenInk,
  shouldRejectNonPenInkMove,
} from '../lib/inkPointerPolicy'
import { HAND_GESTURE_CLAIM } from '../../../src/lib/handGestures'
import {
  tabletButtonActionFromPointer,
  tabletButtonIdentityFromPointer,
} from '../lib/tabletButtons'
import { isCommandAction, registerPenCommands } from '../lib/penActions'
import { activeProfileId, effectiveTabletButtons } from '../lib/penBindings'
import { getDetectedModelId, subscribeDetectedTablet } from '../lib/penBindingsRuntime'
import { nextPenEraserHold, penEraserHeldFor, type PenEraserHold } from '../lib/penEraserHold'
import {
  keepHiddenSectionInkOnPage,
  sectionPoint,
  strokeTop,
  type InkSection,
  type SectionLeftovers,
  type SerializedSection,
  hiddenSectionPictureIds,
  hiddenSectionTextFieldIds,
  SECTION_HEADER_PX,
  SECTION_TITLE_MAX,
  SUBSECTION_WIDTH_MIN,
  applySharedSectionEdges,
  clampSectionLeft,
  clampSectionWidth,
  collapseSection,
  expandSection,
  growBodyRoom,
  keepSectionEdgesOnPage,
  fitSectionRight,
  applyBodyResize,
  minBodyHeightPx,
  pageHeightForHeads,
  planBodyResize,
  planSectionDrag,
  planSectionRaise,
  headerStrokeCount,
  insertSection,
  nextSectionTop,
  planBodyRoom,
  planCollapse,
  planInsertSection,
  planMergeSections,
  sectionsAfterMerge,
  readSections,
  reorderSection,
  sectionMoveLayout,
  sectionRaiseLimit,
  sectionReorderMark,
  serializeSections,
  sortSections,
  topLevelSectionIndex,
} from '../lib/inkSections'
import {
  PAGE_START_WIDTH,
  SCROLL_ROOM,
  WRITE_CAP_HEIGHT,
  PDF_SHEET_CAP_HEIGHT,
  WRITE_CAP_WIDTH,
  WRITE_MARGIN_X,
  WRITE_MARGIN_Y,
  paintedStayExtent,
  savedInkPage,
  writePageStayExtent,
  mapClientToPage,
  paperScrollBoundsFromVisualRect,
  paperSheetLayoutShift,
  liveWriteStayPut,
  scrollForZoomedOriginPad,
  textOriginCssPx,
  writeExtentFromContent,
} from '../lib/noteCanvas'
import { keepMarkOnPage } from '../lib/paperCore'
import { inkBitmapCache, inkModelSignature } from '../lib/inkBitmapCache'
import { IDENTITY_AXIS, inkAxisMapOf, keepMarkOnPageAxis, planHeldInkRemap, type InkAxisMap, type InkBitmapGeometry } from '../lib/inkGrowRemap'
import { viewportRasterEnabled } from '../lib/viewportRasterFlag'
import {
  placeViewportRaster,
  viewportRasterShift,
  viewportRasterViewOf,
  type ViewportRasterPlacement,
  type ViewportRasterRegion,
  type ViewportRasterView,
} from '../lib/viewportRasterPlan'
import type { ViewportRaster } from '../lib/viewportRaster'
import {
  paperRulingBackgroundPosition,
  paperRulingTileOrigin,
} from '../lib/paperRuling'
import { noteLinksAfterOriginGrow, type NoteLinkRecord } from '../lib/noteLink'
import { noteTextFieldsAfterOriginGrow, noteTextFieldsAfterSectionMoves, noteTextFieldTopPx, type GrownMarks, type HeldPlaces, type NoteTextField } from '../lib/noteTextField'
import { paperPagesSized } from '../lib/watchPaperPages'
import { holdInkSheet } from '../lib/inkSheetHeight'
import {
  applyVisualGrowCorrection,
  lockPaperViewportEditorScroll,
  pinPaperViewportAfterExtentGrow,
  schedulePaperVisualGrowRefresh,
  VISUAL_GROW_REFRESH_FRAMES,
} from '../lib/paperCaretScroll'
import {
  continueLiveWriteStroke,
  growLiveInkAndMapNext,
  HAS_INK_EXTENT_CLASS,
  INK_WIDTH_ANCHOR_CLASS,
  clearInkExtentStyles,
  inkExtentStyleValues,
  inkWidthExtentFactor,
  inkOverlayPixelSize,
  INK_MAX_VIEW_QUALITY_ZOOM,
  INK_MIN_INLINE_QUALITY,
  inkStrokePaintScale,
  inkWidthNeedsAnchor,
  adoptPaintedInkPage,
  inkPageForLayoutScale,
  pendingGrowScale,
  resolvePaintedLayoutGrow,
  textAbsorbTargetHeight,
  textTypingRoomHeight,
  growPageAroundLiveMark,
  minEdgeGrowOf,
} from '../lib/paperGrow'
import { readSavedInkStrokes } from '../lib/inkDocument'
import type { LeavingSheet } from '../lib/leavingInk'
import { boxOfStrokes, carriedStroke, insertStep, keepGesture, lastPenStroke, roomFor, withCarriedInk, type CarriedInk, type InkFrame, type KeptGesture } from '../lib/carriedInk'
import { arrivedStrokeScale, boardEditedSince, externalInkRetryDelay, planExternalInk, strokesNotOnBoard, type ModelMap } from '../lib/inkExternalReload'
import { DraftingGuides, type DraftingReadout } from './DraftingGuides'
import { DraftingPanel } from './DraftingPanel'
import { hasSameCircle } from '../lib/compassCircle'
import { detentRadiusMm } from '../lib/compassSnap'
import { famdRefusalOf, inkRefused, refreshFamdOwner, tellUnsavedInk } from '../lib/famdOwnerGate'
import {
  MM_PER_INCH,
  asCompassPose,
  clampCompassRadius,
  clearThroughPoints,
  compassArcFill,
  compassCentreMarkSegments,
  compassRadiiNorm,
  compassTurnSign,
  defaultPoseFor,
  draftingGeometryChanged,
  draftingToolLabel,
  formatDegrees,
  formatHeading,
  formatLength,
  keepPoseOnSheet,
  loadDraftingSettings,
  magnetThresholdMm,
  mapDraftingPoints,
  mmToNorm,
  nearestInkPoint,
  normToMm,
  pxPerMmOnDisplay,
  nudgePose,
  parallelArrowDirection,
  placeEdgeThroughPoints,
  resetParallelReference,
  sampleCompassArc,
  sampleCompassCircle,
  saveDraftingSettings,
  setParallelMode,
  snapAngle,
  snapToDraftingTools,
  penDownOnToolBody,
  strokeRunsAlongDraftingTool,
  snapToThroughPoints,
  stepParallelPose,
  type SheetPoint,
  type CompassDrawEvent,
  type CompassPose,
  type DraftingDisplay,
  type DraftingKind,
  type DraftingPose,
  type DraftingSettings,
  type DraftingToolState,
} from '../lib/draftingTools'
import { keyOf, shortcutLetter } from '../lib/shortcutGuards'
import {
  createHandwritingSeed,
  synthesizeHandwriting,
  synthesizeHandwritingToFit,
  type HandwritingSynthesisResult,
  type SynthesizedInkStroke,
} from '../lib/textToHandwriting'

type HandwritingDbModule = typeof import('../lib/handwritingDb')
type KatexModule = typeof import('katex')
type RecognitionModule = typeof import('../../../src/lib/recognition')

let handwritingDbModulePromise: Promise<HandwritingDbModule> | null = null
let katexModulePromise: Promise<KatexModule> | null = null
let recognitionModulePromise: Promise<RecognitionModule> | null = null
let loadedRecognitionModule: RecognitionModule | null = null

const loadHandwritingDbModule = () => {
  handwritingDbModulePromise ??= import('../lib/handwritingDb')
  return handwritingDbModulePromise
}

const loadRecognitionResources = async (force = false) => (
  (await loadHandwritingDbModule()).loadRecognitionResources(force)
)
const clearHandwritingTraining = async () => (
  (await loadHandwritingDbModule()).clearHandwritingTraining()
)
const importGlyphenWerkZip = async (
  ...args: Parameters<HandwritingDbModule['importGlyphenWerkZip']>
) => (
  (await loadHandwritingDbModule()).importGlyphenWerkZip(...args)
)
const learnFromContextualRecognition = async (
  ...args: Parameters<HandwritingDbModule['learnFromContextualRecognition']>
) => (
  (await loadHandwritingDbModule()).learnFromContextualRecognition(...args)
)
const learnFromRecognitionCorrection = async (
  ...args: Parameters<HandwritingDbModule['learnFromRecognitionCorrection']>
) => (
  (await loadHandwritingDbModule()).learnFromRecognitionCorrection(...args)
)

const loadKatexModule = async () => {
  katexModulePromise ??= Promise.all([
    import('katex'),
    import('katex/dist/katex.min.css'),
  ]).then(([module]) => module)
  return katexModulePromise
}

const loadRecognitionModule = async () => {
  recognitionModulePromise ??= import('../../../src/lib/recognition').then((module) => {
    loadedRecognitionModule = module
    return module
  })
  return recognitionModulePromise
}

const SOURCE_WIDTH = PAGE_START_WIDTH
const SOURCE_HEIGHT = 1273
const LASSO_TITLE = 'Lasso (L): Handschrift einkreisen, dann ziehen zum Verschieben · an den Griffen größer, kleiner oder gespiegelt ziehen · Pfeiltasten schieben, D dupliziert, R färbt, Entf löscht'
const MAX_SOURCE_HEIGHT = WRITE_CAP_HEIGHT
const MAX_SOURCE_WIDTH = WRITE_CAP_WIDTH
const WRITE_SLACK_HEIGHT = WRITE_MARGIN_Y
const WRITE_SLACK_WIDTH = WRITE_MARGIN_X
const EXPORT_SCALE = 2
/** Fallback hold time after the last real movement to beautify a figure. */
const SHAPE_DWELL_MS = 700
const SHAPE_DWELL_HINT_MS = 260

/** Backing-store size for the ink canvases. Higher when zoomed in so CSS scale stays sharp. */
const computeInkPixelSize = (layoutWidth: number, layoutHeight: number, viewZoom: number, inlineMode: boolean) => (
  inkOverlayPixelSize(layoutWidth, layoutHeight, viewZoom, inlineMode, window.devicePixelRatio || 1)
)

/**
 * A placed picture stands in as a two-point stroke (its top and bottom edge) while a
 * section edit runs, so the edit moves, folds and unfolds it exactly like the ink
 * around it. Stand-ins are never painted, saved or kept in the history.
 */
type PictureStandIn = InkStroke & { sheetPictureId: string }
const pictureIdOf = (stroke: InkStroke) => (stroke as Partial<PictureStandIn>).sheetPictureId
const pictureStandIn = (id: string, top: number, bottom: number): PictureStandIn => ({
  sheetPictureId: id,
  color: '#000000',
  baseWidth: 0,
  pressureEnabled: false,
  points: [sectionPoint(0.5, top), sectionPoint(0.5, Math.max(top, bottom))],
} as unknown as PictureStandIn)
/** A text box placed on the sheet stands in the same way (its top and bottom edge) while a section edit runs. */
type TextFieldStandIn = InkStroke & { sheetTextFieldId: string }
const textFieldIdOf = (stroke: InkStroke) => (stroke as Partial<TextFieldStandIn>).sheetTextFieldId
const textFieldStandIn = (id: string, top: number, bottom: number): TextFieldStandIn => ({
  sheetTextFieldId: id,
  color: '#000000',
  baseWidth: 0,
  pressureEnabled: false,
  points: [sectionPoint(0.5, top), sectionPoint(0.5, Math.max(top, bottom))],
} as unknown as TextFieldStandIn)
const isPlacedStandIn = (stroke: InkStroke) => Boolean(pictureIdOf(stroke) || textFieldIdOf(stroke))

/**
 * Bands taken off the sheet (dissolved or merged away), kept for undo with their typed titles. `marks` holds the edges
 * of each band as the points of a stroke, so whatever moves the ink of the history moves the place of the band too.
 */
type HeldBands = { sections: InkSection<InkStroke>[]; marks: InkStroke[] }
const holdBands = (sections: InkSection<InkStroke>[]): HeldBands => ({
  sections,
  marks: sections.map((section) => ({
    color: '#000000',
    baseWidth: 1,
    pressureEnabled: false,
    points: [{ ...section.top, x: section.left }, { ...section.bodyTop, x: section.width }],
  }) as unknown as InkStroke),
})

/**
 * A section resize, or with `header` a move of that section into the free room above it. With `bands` it takes
 * those bands off (`deltaPx` 1) or puts them back from `held` (-1); no ink moves. `titles` takes the text boxes
 * out again that hold the typed titles meanwhile.
 */
type SectionShiftStep = { sectionId: string; deltaPx: number; header?: boolean; bands?: string[]; held?: HeldBands; titles?: () => void }

type InkWindow = { y0: number; y1: number }
type InkVisibleRange = { top: number; bottom: number }
/** Where the committed canvas goes once its bitmap is painted: the slice, the sheet it is a slice of, and the sheet rows (layout px) it holds. */
type CommittedInkPlan = { window: InkWindow; paper: { width: number; height: number } | null; top: number; bottom: number }
/** True when the rows hold every visible row of the sheet. */
const inkRowsCoverVisible = (rows: { top: number; bottom: number }, visible: InkVisibleRange, sheetHeight: number) => {
  const top = Math.min(Math.max(0, visible.top), sheetHeight)
  const bottom = Math.max(top, Math.min(sheetHeight, visible.bottom))
  return bottom - top < 0.5 || (rows.top <= top + 0.5 && rows.bottom >= bottom - 0.5)
}
/** Final slice check after the last scroll event, in case scrollend never fires. */
const INK_WINDOW_IDLE_MS = 320
/**
 * The ink bitmap is re-sliced and re-rasterised once no camera zoom came for
 * this long; in between, the sheet's CSS zoom scales the existing bitmap. The
 * paper view writes the zoom once per gesture (its preview is a compositor
 * scale), so this only folds programmatic bursts; a longer wait just kept the
 * ink soft after every zoom.
 */
const ZOOM_SETTLE_MS = 48
/** The page has been open this long before the trained letters are read in idle time. */
const TRAINED_LETTERS_PREWARM_MS = 2500
/**
 * A pinch or wheel zoom that rests this long (and two frames more) is
 * re-rastered at the zoom its preview shows, before the camera commits (150
 * to 240 ms after the last step): the sharp ink is then already there, or
 * well under way, at the commit.
 */
const ZOOM_PREVIEW_RASTER_MS = 60
/**
 * Outside a gesture (a programmatic zoom: a PDF fit, a reset) the visible
 * sheet is covered at once at most this often; a burst of camera writes still
 * folds into the one settle, as before.
 */
const ZOOM_COVER_FOLD_MS = 250

/**
 * Visible sheet range in paper layout px. Client rects carry the plane's CSS
 * zoom, so visual scroll px and layout ink px do not get mixed: offsetTop
 * (layout px) against scrollTop (visual px) put the slice below the sheet at
 * 250% and the bottom of the page had no ink canvas at all.
 */
/**
 * Everything a section band shows, as one string: the bands are built again
 * when it changes. Section edges are moved in place (page growth, rescale),
 * so the array alone would not tell.
 */
const sectionBandsSignature = (sections: readonly InkSection<InkStroke>[]) => sections.map((section) => [
  section.id,
  section.parentId ?? '',
  section.left,
  section.width,
  section.top.y,
  section.bodyTop.y,
  section.collapsed ? 1 : 0,
  section.title,
  section.hidden ? section.hidden.strokes.length + section.hidden.sections.reduce((sum, child) => sum + (child.hidden?.strokes.length ?? 0), 0) : -1,
].join('\u0001')).join('\u0002')

/**
 * A run of turns of one selection. The ink is always turned from `base` (as it was before the first turn) about the same
 * point, so the angle counts from the original orientation and 0 gives the original ink back. It lasts while the strokes
 * are the very array the last turn left (any other edit, an undo or a new selection starts a new run).
 */
type InkTurnSession = {
  strokes: readonly InkStroke[]
  base: InkStroke[]
  indexes: readonly number[]
  pivotX: number
  pivotY: number
  shiftX: number
  shiftY: number
  total: number
}

/** The size readout of a resize drag, under the box: one percentage for an even scale, "x × y" for a stretch. Null clears it. */
const showInkSize = (box: HTMLElement | null, resize: Pick<InkSelectResize, 'scaleX' | 'scaleY'> | null) => {
  if (!box) return
  const out = box.querySelector<HTMLElement>('.lw-selection-angle')
  if (!resize) {
    if ('sizing' in box.dataset) { delete box.dataset.sizing; if (out && !('turning' in box.dataset)) out.textContent = '' }
    return
  }
  const x = Math.round(Math.abs(resize.scaleX) * 100)
  const y = Math.round(Math.abs(resize.scaleY) * 100)
  box.dataset.sizing = ''
  if (out) out.textContent = x === y || Math.abs(Math.abs(resize.scaleX) - Math.abs(resize.scaleY)) < 0.005 ? `${x} %` : `${x} × ${y} %`
}

const measureInkWindow = (paper: HTMLElement, scroller: HTMLElement, rotation: number) => {
  const paperRect = paper.getBoundingClientRect()
  const scrollerRect = scroller.getBoundingClientRect()
  return measureVisibleInkBox({
    scrollerLeft: scrollerRect.left,
    scrollerTop: scrollerRect.top,
    scrollerWidth: scroller.clientWidth,
    scrollerHeight: scroller.clientHeight,
    paperLeft: paperRect.left,
    paperTop: paperRect.top,
    paperVisualWidth: paperRect.width,
    paperVisualHeight: paperRect.height,
    paperLayoutWidth: paper.offsetWidth,
    paperLayoutHeight: paper.offsetHeight,
    rotation,
  })
}

const strokeIntersectsWindow = (stroke: { points: Array<{ x: number; y: number }> }, window: InkWindow) => {
  // Cached per stroke: every scroll repaint used to read every point.
  const bounds = strokePointBounds(stroke.points)
  const minY = bounds.minY < 1 ? bounds.minY : 1
  const maxY = bounds.maxY > 0 ? bounds.maxY : 0
  const pad = 0.03
  return maxY >= window.y0 - pad && minY <= window.y1 + pad
}

type InkCanvasBoxStyle = ReturnType<typeof inkWindowLayoutStyle> | ReturnType<typeof liveInkSliceLayoutStyle>

const applyInkBoxToCanvases = (canvases: Array<HTMLCanvasElement | null>, box: InkCanvasBoxStyle) => {
  for (const canvas of canvases) {
    if (!canvas) continue
    if (canvas.style.top !== box.top) canvas.style.top = box.top
    if (canvas.style.height !== box.height) canvas.style.height = box.height
    if (canvas.style.left !== box.left) canvas.style.left = box.left
    if (canvas.style.right !== box.right) canvas.style.right = box.right
    if (canvas.style.width !== box.width) canvas.style.width = box.width
    if (canvas.style.bottom !== box.bottom) canvas.style.bottom = box.bottom
  }
}

const applyInkWindowToCanvases = (
  canvases: Array<HTMLCanvasElement | null>,
  window: InkWindow,
  paper: { width: number; height: number } | null = null,
) => {
  // Pin the bitmap to the paper box inside the extra-room overlay. 0%/100%
  // fills the board (paper+2·SCROLL_ROOM) while 0–1 ink is the paper. In
  // layout px when the paper is measured: a percentage box stretches the
  // bitmap in the frame the sheet grows, before any redraw can re-place it.
  applyInkBoxToCanvases(canvases, inkWindowLayoutStyle(window, paper))
}

/**
 * The live layer covers only the visible sheet plus a guard (its own slice,
 * in layout px), or the committed slice when that is no bigger. A stroke in
 * progress is always under the pen, so nothing is lost — and the bitmap the
 * compositor has to take every frame shrinks from several viewports to
 * about one.
 */
const applyLiveInkBoxToCanvas = (
  canvas: HTMLCanvasElement | null,
  box: InkLayoutBox | null,
  window: InkWindow,
  paper: { width: number; height: number } | null = null,
) => {
  applyInkBoxToCanvases([canvas], box ? liveInkSliceLayoutStyle(box) : inkWindowLayoutStyle(window, paper))
}

/**
 * Clear the live layer. With the box of everything painted since the last
 * wipe (device px) only that area is cleared; the slice bitmap can be several
 * viewports tall, and clearing all of it after every letter costs a full
 * texture upload per pen lift.
 */
const wipeLiveInkCanvas = (
  canvas: HTMLCanvasElement | null,
  painted: { x0: number; y0: number; x1: number; y1: number } | null = null,
) => {
  if (!canvas || !canvas.width || !canvas.height) return
  const context = canvas.getContext('2d', { alpha: true })
  if (!context) return
  context.setTransform(1, 0, 0, 1, 0, 0)
  if (!painted) {
    context.clearRect(0, 0, canvas.width, canvas.height)
    return
  }
  const x0 = Math.max(0, Math.floor(painted.x0) - 1)
  const y0 = Math.max(0, Math.floor(painted.y0) - 1)
  const x1 = Math.min(canvas.width, Math.ceil(painted.x1) + 1)
  const y1 = Math.min(canvas.height, Math.ceil(painted.y1) + 1)
  if (x1 > x0 && y1 > y0) context.clearRect(x0, y0, x1 - x0, y1 - y0)
}

const releasePointerCaptureSafe = (target: EventTarget | null, pointerId: number) => {
  if (!(target instanceof Element)) return
  try {
    if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId)
  } catch {
    // Chromium on Wayland can throw if capture was already cleared by the compositor.
  }
}

const releaseInkPointerCaptures = (targets: Array<EventTarget | null | undefined>, pointerId: number | null) => {
  if (pointerId === null) return
  for (const target of targets) releasePointerCaptureSafe(target ?? null, pointerId)
}

const clearInkCursor = () => {
  try {
    document.documentElement.style.removeProperty('cursor')
    document.body.style.removeProperty('cursor')
  } catch {
    // ignore
  }
}

const isInkSurfaceTarget = (target: EventTarget | null) => isDrawingInkSurfaceTarget(target)

const elementFromPointSafe = (x: number, y: number) => {
  try {
    return document.elementFromPoint(x, y)
  } catch {
    return null
  }
}

/**
 * Pen and touch on a section title must keep drawing. The field is the hit
 * target, so this drops it for the rest of the gesture and starts the stroke
 * on whatever sits underneath (the sheet). A mouse click is left on the field.
 */
const forwardSectionTitlePointer = (event: ReactPointerEvent<HTMLInputElement>) => {
  if (event.pointerType !== 'pen' && event.pointerType !== 'touch') return false
  const input = event.currentTarget
  event.preventDefault()
  event.stopPropagation()
  try {
    if (input.hasPointerCapture(event.pointerId)) input.releasePointerCapture(event.pointerId)
  } catch {
    // The pen must not stay captured on the title.
  }
  input.style.pointerEvents = 'none'
  const restore = () => {
    input.style.pointerEvents = ''
    window.removeEventListener('pointerup', restore, true)
    window.removeEventListener('pointercancel', restore, true)
  }
  window.addEventListener('pointerup', restore, true)
  window.addEventListener('pointercancel', restore, true)
  const below = elementFromPointSafe(event.clientX, event.clientY)
  if (!(below instanceof Element) || below === input) return true
  const source = event.nativeEvent
  try {
    below.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      clientX: source.clientX,
      clientY: source.clientY,
      screenX: source.screenX,
      screenY: source.screenY,
      pointerId: source.pointerId,
      pointerType: source.pointerType,
      pressure: source.pressure,
      tiltX: source.tiltX,
      tiltY: source.tiltY,
      twist: source.twist,
      width: source.width,
      height: source.height,
      button: source.button,
      buttons: source.buttons,
      isPrimary: source.isPrimary,
      view: window,
    }))
  } catch {
    // The sheet still receives the rest of the gesture: the field is transparent.
  }
  return true
}

/** Real hit under the cursor — ignores leftover pointer-capture retargeting. */
/**
 * The arrow of a collapsible `<details>` block under a point of the sheet. In pen mode the ink surface lies over the
 * text, so the block's own summary never receives the press; the arrow zone (the right end of the summary, where
 * the chevron sits) is found by position instead.
 */
const detailsArrowAt = (clientX: number, clientY: number): HTMLElement | null => {
  // By position: the text layer does not take pointer events in pen mode, so hit testing never reaches the summary.
  for (const summary of document.querySelectorAll<HTMLElement>('.cm-live-details > summary')) {
    const rect = summary.getBoundingClientRect()
    if (clientY < rect.top || clientY > rect.bottom || clientX > rect.right || clientX < rect.left) continue
    const zone = 2.4 * (parseFloat(getComputedStyle(summary).fontSize) || 16)
    return clientX >= rect.right - zone ? summary : null
  }
  return null
}

const hitTestChrome = (clientX: number, clientY: number) => (
  drawingChromeFromHit(elementFromPointSafe(clientX, clientY))
)

const clickableChromeControl = (chrome: Element) => (
  chrome.closest('button, [role="button"], [role="menuitem"], select, a, input, textarea, label')
)

const releaseStuckInputFocus = (preferred?: HTMLElement | null) => {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) return
  // Keep intentional board focus (keyboard shortcuts), but never leave the
  // canvas itself focused after pen input — that traps keys/scroll on Hyprland.
  if (active.closest?.('.lw-tth-dialog, .lw-tth-backdrop')) return
  if (active.classList.contains('lw-tablet-canvas')) {
    try { active.blur() } catch { /* ignore */ }
    if (preferred && preferred !== active) {
      try { preferred.focus({ preventScroll: true }) } catch { /* ignore */ }
    }
    return
  }
  if (active === preferred) return
  if (active.closest?.('.lw-drawing-board') && active.tagName === 'CANVAS') {
    try { active.blur() } catch { /* ignore */ }
  }
}

type DrawingTool = 'pen' | 'eraser' | 'select' | 'laser'
type InkMode = 'writing' | 'drawing'
type ArtStudioTab = 'brushes' | 'colors' | 'symbols'
type ArtBrush = 'fineliner' | 'pencil' | 'marker' | 'paintbrush' | 'calligraphy' | 'highlighter' | 'watercolor' | 'spray'
type InkEffect = 'solid' | 'rainbow' | 'aurora' | 'sunset' | 'ocean' | 'gold' | 'silver' | 'neon'
type ArtSymbolCategory = 'all' | 'school' | 'symbols' | 'everyday'
type ArtSymbolId =
  | 'book' | 'calculator' | 'flask' | 'atom' | 'globe' | 'lightbulb' | 'pencil' | 'laptop'
  | 'star' | 'heart' | 'check' | 'warning' | 'info' | 'question' | 'flag' | 'arrow'
  | 'home' | 'user' | 'users' | 'clock' | 'calendar' | 'camera' | 'music' | 'smile' | 'chat'
type RecognitionMode = 'math' | 'text'
type RecognitionPreference = 'auto' | RecognitionMode
type RecognitionScope = 'page' | 'selection'
type SelectionPurpose = 'conversion' | 'math-correction' | 'edit'
type MathSolverPlacement = 'auto' | 'same-line' | 'next-line'

type SelectionRect = BoardSelectionRect

export type InkStroke = Stroke & {
  color: string
  purpose?: 'handwriting' | 'art'
  /** `fill` is a flood-fill outline (see lib/inkFill); every other id is a drawing brush. */
  brush?: ArtBrush | typeof FILL_BRUSH
  colorEffect?: InkEffect
  opacity?: number
  textureSeed?: number
  keepColor?: boolean
  /** Helper line of a construction (compass, construction mode): coloured and hidden by the construction view. */
  construction?: boolean
  /** Construction layer id (lib/constructionLayers.ts). Always set together with `construction`. */
  layerId?: string
  symbolId?: ArtSymbolId
  symbolRotation?: number
  /** Configured math stamp. Paths are rebuilt from these, so a reload keeps the same figure. */
  figureId?: MathFigureId
  figureParams?: Record<string, number>
  /** Line thickness in page units. Size does not change it. */
  figureLineWidth?: number
  /** SVG paths stored with the stamp so another app can stroke the same figure. */
  figurePaths?: readonly string[]
  /** Typed f(x). Paths are sampled again from the expression when the page loads. */
  graphExpression?: string
  graphXMin?: number
  graphXMax?: number
  graphPaths?: readonly string[]
}

type MathSolverHistoryEntry = {
  action: MathSolverAction
  input: string
  output: string[]
  placement: Exclude<MathSolverPlacement, 'auto'>
  fontSize: number
  lineSpacing: number
  createdAt: string
}

type MathSolverSelection = {
  rect: SelectionRect
  strokes: InkStroke[]
  tokens: RecognitionToken[]
  status: 'recognizing' | 'ready' | 'error'
  input: string
  latex: string
  confidence: number
  error?: string
}

type MathCorrectionLine = {
  id: string
  strokes: InkStroke[]
  tokens: RecognitionToken[]
  rect: SelectionRect
  input: string
  latex: string
  confidence: number
  recognitionRisk: boolean
  confirmed: boolean
}

type MathCorrectionSession = {
  rect: SelectionRect
  status: 'recognizing' | 'checking' | 'editing' | 'ready' | 'error'
  lines: MathCorrectionLine[]
  result?: MathCheckResult
  error?: string
}

type PendingSolverTap = {
  stroke: InkStroke
  snapshot: InkStroke[]
  point: Pick<StrokePoint, 'x' | 'y'>
  at: number
  timer: number
}

type DrawingDocument = {
  schemaVersion: 1
  title: string
  paperStyle: PaperStyle
  sourceWidth: number
  sourceHeight: number
  sourceOriginX?: number
  sourceOriginY?: number
  overlayQuality?: number
  overlayQualityZoom?: number
  createdAt: string
  updatedAt: string
  strokes: InkStroke[]
  searchTranscript?: string
  transcriptMode?: 'text-and-math'
  transcriptUpdatedAt?: string
  recognitionPreference?: RecognitionPreference
  detectedRecognitionMode?: RecognitionMode
  mathSolverEnabled?: boolean
  mathSolverHistory?: MathSolverHistoryEntry[]
  /** Collapsible handwriting sections; hidden body ink lives inside a collapsed one. */
  sections?: SerializedSection[]
  /** Undo and redo steps, so Ctrl+Z and Ctrl+Y still work after the app was closed. */
  inkHistory?: EncodedInkHistory<InkStroke>
  /** PDF notes: the page column the ink was placed against (lib/pdfInkSheet.ts, lib/pdfInkLayout.ts). */
  pdfLayout?: PdfSheetLayoutRecord
  /** Construction layers (lib/constructionLayers.ts). Missing in a note that never used layers. */
  constructionLayers?: ConstructionLayer[]
  activeConstructionLayer?: string
}

/** A page another device wrote, judged against the board: the strokes to add and the frame they were made in. */
type PlannedExternalInk = {
  added: InkStroke[]
  nextPage: Partial<DrawingDocument> & Record<string, unknown>
  baseScale: ModelMap
  snapshot: InkStroke[]
  waited: boolean
}

export type DrawingSavePayload = {
  id?: string
  title: string
  /** Generated only when a Markdown image is explicitly requested. */
  imageData?: string
  drawingJson: string
  /** The version of the note's page these strokes come from, '' for a board that began without one. */
  inkBase?: string
  /** What the saved layer contains, for the note's statistics. */
  inkSummary?: InkSummary
  /** The page had grown on the screen only: where its boxes and links stand on it, written with it. */
  grownMarks?: GrownMarks
  /** The board that saves (`boardKey`), for a host that can have made another one for the same note since. */
  boardKey?: number
  /** The note whose page this board was made for, and when (`noteMoveTurn`). The save goes there and nowhere else (`inkSaveNote`, `writeNoteInk`). */
  notePath?: string
  noteTurn?: number
  /** This page among those that wait to be saved, and those it has taken in (lib/unsavedInk.ts). `late`: its board is gone. */
  pageKey?: string
  pageHolds?: string[]
  late?: boolean
  /** Set apart: why it can go into no note (lib/inkStore.ts). */
  why?: ApartWhy
}

export type InkActivity =
  | { kind: 'stroke'; stroke: InkStrokeActivity }
  | { kind: 'erase'; removed: number }

export type DrawingSaveResult =
  | DrawingAsset
  | { markdown?: string; imageRelativePath?: string }
  | string
  | void

export type DrawingBoardHandle = {
  flush: () => Promise<void>
  /** The strokes of a board whose page is still not read, as the save it may not make. Null when nothing is held back. `closing`: the page of a read board, too. */
  unsavedInk: (closing?: boolean) => DrawingSavePayload | null
  refreshTraining: () => Promise<void>
  supportSnapshot?: () => { tool: string; inkMode: string }
  applySupportTool?: (tool: string) => void
  /** Picture of the open sheet. Null when the page cannot be drawn. */
  exportOpenCanvas: (pdfTitle?: string) => Promise<Uint8Array | null>
  /** Vector PDF or DOCX of the open sheet (strokes as paths, text boxes as real text). Null when it cannot be built. */
  exportInkDocument: (format: 'pdf' | 'docx', options: NoteExportOptions, documentTitle?: string, worksheets?: readonly WorksheetExportItem[]) => Promise<Uint8Array | null>
  /** Ink, text boxes and page boxes of a PDF note, for drawing them onto the PDF's own pages. */
  exportPdfNoteMarks: () => Promise<PdfNoteMarksSnapshot | null>
  /** Paint the restored sheet once heading folds are back. */
  finishCanvasExport: () => void
  /** Lowest written stroke, in paper widths from the top of the sheet; 0 when there is no ink. */
  inkBottom: () => number
  /** How many steps the board can take back and bring back; null while its page is still loading. */
  historyDepth: () => { undo: number; redo: number } | null
  /** The keyboard's undo or redo reached an inserted conversion with nothing typed since: the board takes that step. False: it is not next. */
  stepConversion: (direction: 'undo' | 'redo') => boolean
  /** Px of the sheet that the page as it is stored covers now; null while it is still loading. */
  storedPageHeight: () => number | null
  /** A stroke, an erasure, a lasso or a move is being made, or waits to join the page: the board must not be made again now. */
  inUse: () => boolean
  /**
   * The app is about to write this note's ink itself. What is unsaved is written first; from then on no save of this board
   * runs until `release`, or for good after `handOver`: then the board is about to be made again from the file, and what
   * was drawn or erased since goes to `carry`. Rejects when the ink could not be saved (nothing is held then).
   */
  hold: () => Promise<void>
  /** Held right now. The handle itself does not tell one board from the next: a board gives out a new one whenever it changes. */
  held: () => boolean
  /** The sheet stands still: strokes carried from the board before this one join the page (a page still loading takes them itself). */
  joinCarried: () => void
  /** Strokes made while no board was there: drawn now, where the pen was on the screen. */
  replay: (gestures: KeptGesture[]) => void
  /** Right now a stroke, an erasure or a move is under the pen, or the canvas is being exported. `butPen`: leaves pen strokes out. */
  atWork: (butPen?: boolean) => boolean
  /** Right now a stroke, an erasure or a move is under the pen. A page that only loads or is exported does not count. */
  penDown: () => boolean
  /** The tip has rested on the sheet for so long that its stroke was ended for now; it can go on any moment. */
  penRests: () => boolean
  /** Escape from outside the board: closes the panel or puts away the tool on top. False: there was none. */
  closeTopPanel: () => boolean
  release: () => void
  /** Another note takes the place of this one: what takes the strokes made until that one is seen (`watchLeavingSheet`). Null: this board takes none. */
  leave: () => LeavingSheet<CarriedInk<InkStroke>[number], DrawingSavePayload> | null
  handOver: (carry: (ink: CarriedInk<InkStroke>) => void) => void
  /** Another note has the name of this board's: gives its page away as it is, and saves nothing any more. Null: there is none. */
  setAside: () => DrawingSavePayload | null
  /** The key of its page (DrawingSavePayload.pageKey). */
  pageKey: string
  /** The version of its note this board stands on, null while it has something of its own. */
  inkName: () => { inkBase?: string; pageKey: string } | null
  /** The strokes on the page now, by their id in the live document. Null: the page is not in one (yet), or something is still being drawn. */
  liveStrokes: () => ReadonlySet<string> | null
  /**
   * An older version of the handwriting takes the place of `seen` (`liveStrokes` of the page that was saved), as one step that
   * can be undone and goes to the others like any change. A stroke that is not in `seen` came later and stays. 'sections': one
   * of the two pages has a folded section, whose strokes would get lost. Nothing is changed unless it answers 'done'.
   */
  replaceLiveInk: (ink: Record<string, unknown>, seen: ReadonlySet<string>) => 'done' | 'busy' | 'sections' | 'unreadable'
  /** The undo and redo steps the page came with, without anything done on this board; null while it is loading. */
  loadedDepth: () => { undo: number; redo: number } | null
}

/** See `DrawingBoardProps.foreignErase`. Points and radius are client pixels. */
export type ForeignEraseHost = {
  /** Erases what lies under the eraser path; true when anything went. */
  erase: (path: ReadonlyArray<{ x: number; y: number }>, radius: number) => boolean
  /** Seals what this gesture erased into one undo step; null when nothing was erased. */
  commit: () => number | null
  undo: (step: number) => void
  redo: (step: number) => void
}

export type DrawingBoardProps = {
  settings: Pick<
    AppSettings,
    | 'paperStyle'
    | 'paperSquareMm'
    | 'penColor'
    | 'penWidth'
    | 'pressureEnabled'
    | 'penOnly'
    | 'tabletButtons'
    | 'penBindings'
    | 'smoothing'
    | 'beautifyHandwriting'
    | 'beautifyStrength'
    | 'scribbleEraseSensitivity'
    | 'shapeSnapSensitivity'
    | 'turnSnapDegrees'
    | 'recognitionMode'
    | 'lastRecognitionMode'
    | 'recognitionLanguage'
    | 'enhancedMathRecognition'
    | 'enhancedMathLicenseAccepted'
    | 'qwenVisionRecognition'
    | 'qwenVisionLicenseAccepted'
    | 'experimentalHandwritingToText'
    | 'viewZoomSpeed'
    | 'viewZoomMax'
    | 'keepDrawingAfterInsert'
    | 'marginTranscript'
  >
  onSectionFold?: (sectionIndex: number, collapsed: boolean) => void
  drawingId?: string
  title?: string
  initialDrawingJson?: string | null
  /** Columns for a heavy page. The drawing JSON then only names each stroke. */
  packedInk?: PackedInk | null
  /** The version of that page (DrawingLibraryDocument.inkVersion); null without a page. Undefined: this host does not say. */
  inkVersion?: string | null
  /** That page is not in the file yet (DrawingLibraryDocument.pageKey). */
  inkPageKey?: string
  /** Counts the pages that came from a change of the file under the open note (the sync, another program). */
  externalInkSeq?: number
  /** Goes with every save of this board. */
  boardKey?: number
  /** The note whose page this board shows. Taken once, when the board is made: another note needs another board. */
  notePath?: string | null
  /** The new page cannot be taken into the open board (a stroke was removed or moved, the page changed): load it again. */
  onExternalInkRefused?: () => void
  /** Hands out, once, what was drawn on the board before this one after the page was written (`DrawingBoardHandle.handOver`). */
  takeCarriedInk?: () => CarriedInk<InkStroke> | null
  className?: string
  /** Renders the ink as a transparent layer on the normal note page. */
  inline?: boolean
  /** Enables pointer input without replacing or hiding the keyboard editor. */
  inputActive?: boolean
  /** Split view: this board stands in the pane in use. The other pane becomes the one in use as soon as something in it has the focus. */
  paneActive?: boolean
  /** The note's saved page has not been read yet: a stroke drawn now is kept and replayed once it is in (it would be overwritten otherwise). */
  inkPending?: boolean
  onSaveDrawing: (payload: DrawingSavePayload) => Promise<DrawingSaveResult>
  /**
   * A page this board could not write and cannot keep: the board has closed (`failed`), or these are strokes drawn before the
   * page of the note was read, and it cannot be read (`unread`: never to be written over it). The host takes it from here.
   */
  onUnsavedInk?: (payload: DrawingSavePayload, reason: 'failed' | 'unread') => void
  /** Returns true only when the Markdown was actually inserted into an open note. */
  /** Puts text into the note; false when there is none to put it into. */
  onInsertMarkdown: (markdown: string) => InsertedNoteText | false
  onSettingsChange?: (settings: Partial<AppSettings>) => void
  /** All settings, for the optional AI reading of a line. Without them it is not offered. */
  aiSettings?: AppSettings
  onDirtyChange?: (dirty: boolean) => void
  /** Reports finished strokes and erased strokes for the note's quiet statistics. */
  onInkActivity?: (activity: InkActivity) => void
  onTrainingChanged?: (sampleCount: number) => void
  /**
   * Marks under the ink that are not strokes (PDF text highlights). The
   * eraser takes them off too, and one undo step brings back both.
   */
  foreignErase?: ForeignEraseHost
  /** Asked before the board's own undo or redo; true when the step was one of the whole note (an inserted note). */
  onHistoryStep?: (direction: 'undo' | 'redo') => boolean
  /** A new step of the pen (no undo, no redo): nothing that was taken back before can come back. */
  onNewStep?: () => void
  onOpenGlyphenWerk?: () => void
  onClose?: () => void
  pagePaperStyle?: PaperStyle
  onPagePaperChange?: (style: PaperStyle) => void
  confirmDestructive?: (message: string) => Promise<boolean>
  /** Collapsible sections move ink up and down the sheet; off for PDF notes, whose ink must stay on its page. */
  sectionsEnabled?: boolean
  /** Sheet-relative note links. Remapped with the ink when the write page grows. */
  noteLinks?: readonly NoteLinkRecord[]
  /** `page`: the page of ink they stand on now, when it grew. */
  onNoteLinksExtent?: (links: readonly NoteLinkRecord[], held?: HeldPlaces, page?: { width: number; height: number }) => void
  /** Sheet-relative keyboard text fields. Remapped with the ink when the write page grows. */
  textFields?: readonly NoteTextField[]
  onTextFieldsExtent?: (fields: readonly NoteTextField[], held?: HeldPlaces, page?: { width: number; height: number }) => void
  /** The page grew: how the places in the undo steps of the boxes move. `held`: on screen only so far. */
  onBoxStepsExtent?: (place: (fields: readonly NoteTextField[]) => readonly NoteTextField[], held: boolean) => void
  /** The typed title of a section that is dissolved becomes a text box in its place. Hands back how to take it out again; null: it cannot. */
  onSectionTitleOut?: (title: string, place: { x: number; y: number; aspect: number }) => (() => void) | null
  /** A page was loaded, or this board goes: held places (HeldPlaces) end. Hands back the boxes and links as the note's file has them. */
  onPlacesOfFile?: () => { fields: readonly NoteTextField[]; links: readonly NoteLinkRecord[] } | null
  /** The saved page box (size, origin pad) of the opened drawing is on the sheet now. */
  onPageBoxApplied?: () => void
  /** A shared note open for live co-editing: strokes sync as a CRDT and the others' pens show on the sheet. */
  liveNote?: LiveNote | null
}

const EMPTY_LIVE_PEOPLE: readonly import('../lib/collab/liveNotes').LivePerson[] = []

/** One inserted conversion in the undo history: its text, and whether its ink left the page, the transcript of before. */
type ConversionStep = { text: InsertedNoteText; cleared: boolean; transcript: string; transcriptAt: string | null }

/** The board the pen or the keyboard was in last: it answers undo and redo keys when nothing has the focus. */
let lastUsedBoard: HTMLElement | null = null

type Notice = { kind: 'success' | 'error' | 'info'; text: string }

const cloneStrokes = (strokes: InkStroke[]): InkStroke[] => strokes.map((stroke) => ({
  ...stroke,
  points: stroke.points.map((point) => ({ ...point })),
  ...(stroke.figureParams ? { figureParams: { ...stroke.figureParams } } : {}),
  ...(stroke.figurePaths ? { figurePaths: stroke.figurePaths.slice() } : {}),
  ...(stroke.graphPaths ? { graphPaths: stroke.graphPaths.slice() } : {}),
}))

// Committed strokes are immutable. History can therefore share their point arrays
// instead of copying an entire page on every pen-down event.
const snapshotStrokes = (strokes: InkStroke[]): InkStroke[] => strokes.slice()

/** A failed silent autosave is retried after this pause while the page stays dirty. */
export const INK_SAVE_RETRY_DELAY_MS = 4_000
/** `flush` rewrites the page while strokes keep landing during a write, up to this many rounds. */
export const INK_FLUSH_MAX_ROUNDS = 6
/** How long a flush waits for the page restore to replay a buffered stroke. */
const INK_FLUSH_RESTORE_WAIT_MS = 60_000
/** The same for the note's page that has not been read at all: then the strokes go to the recovery of unsaved work. */
const INK_FLUSH_PAGE_WAIT_MS = 8_000
/** A stroke that began while a picture of the sheet is made waits this long for it. */
const SHEET_PRESS_WAIT_MS = 4_000
/** A save waits longer: nobody's pen is held up, and an export of many pages takes its time. */
const SHEET_SAVE_WAIT_MS = 20_000
const PAGE_LATE_NOTICE = 'Die Handschrift wird noch geladen – bitte kurz warten.'

const BACKGROUND_RECOGNITION_CHUNK = 24

/**
 * Keeps invisible indexing cooperative. Whole-page recognition scales poorly
 * because spatial segmentation compares many stroke pairs; bounded row chunks
 * keep each main-thread slice short and preserve fractions/scripts in a row.
 */
const backgroundRecognitionChunks = (strokes: InkStroke[], sourceHeight: number): InkStroke[][] => {
  void sourceHeight
  const ordered = handwritingStrokes(strokes)
    .map((stroke) => {
      let left = 1
      let centerY = 0
      stroke.points.forEach((point) => {
        left = Math.min(left, point.x)
        centerY += point.y
      })
      return { stroke, left, centerY: centerY / Math.max(1, stroke.points.length) }
    })
    .sort((first, second) => first.centerY - second.centerY || first.left - second.left)
    .map(({ stroke }) => stroke)
  const chunks: InkStroke[][] = []
  for (let index = 0; index < ordered.length; index += BACKGROUND_RECOGNITION_CHUNK) {
    chunks.push(ordered.slice(index, index + BACKGROUND_RECOGNITION_CHUNK))
  }
  return chunks
}

const waitForBackgroundIdle = () => new Promise<void>((resolve) => {
  window.requestIdleCallback(() => resolve(), { timeout: 1_500 })
})

const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value))

const paperLabel: Record<PaperStyle, string> = Object.fromEntries(
  PAPER_STYLES.map((item) => [item.id, item.label]),
) as Record<PaperStyle, string>

const colorChoices: string[] = [...PEN_COLOR_CHOICES]
/** Keys 1-3 pick a thin, medium or thick pen. */
const PEN_WIDTH_PRESETS: Record<string, number> = { 1: 2, 2: 4, 3: 8 }
const RECENT_COLORS_KEY = 'fanotes.ink.recentColors'
function readRecentColors(): string[] {
  try {
    const parsed = JSON.parse(globalThis.localStorage?.getItem(RECENT_COLORS_KEY) ?? '[]')
    return Array.isArray(parsed) ? migrateRecentColors(parsed.filter((color): color is string => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color))).filter((color) => !colorChoices.includes(color)).slice(0, 5) : []
  } catch { return [] }
}
/** Drawing colours for the Wacom quick menu ring (Textmarker yellow first). */
const QUICK_ART_COLORS: string[] = [...QUICK_ART_COLOR_CHOICES]
const artColorChoices: string[] = [...ART_COLOR_CHOICES]

const ART_BRUSHES: ReadonlyArray<{
  id: ArtBrush
  label: string
  description: string
  defaultWidth: number
  pressure: boolean
}> = [
  { id: 'fineliner', label: 'Fineliner', description: 'klar & präzise', defaultWidth: 3, pressure: false },
  { id: 'pencil', label: 'Bleistift', description: 'weich texturiert', defaultWidth: 3.5, pressure: true },
  { id: 'marker', label: 'Marker', description: 'satt & gleichmässig', defaultWidth: 9, pressure: false },
  { id: 'paintbrush', label: 'Pinsel', description: 'dynamischer Druck', defaultWidth: 11, pressure: true },
  { id: 'calligraphy', label: 'Kalligrafie', description: 'schräge Breitfeder', defaultWidth: 9, pressure: true },
  { id: 'highlighter', label: 'Textmarker', description: 'transparent', defaultWidth: 22, pressure: false },
  { id: 'watercolor', label: 'Aquarell', description: 'lasierende Kanten', defaultWidth: 20, pressure: true },
  { id: 'spray', label: 'Spray', description: 'feine Partikel', defaultWidth: 26, pressure: false },
]

type ArtSymbolDefinition = {
  id: ArtSymbolId
  label: string
  category: Exclude<ArtSymbolCategory, 'all'>
  paths: readonly string[]
}

const ART_SYMBOL_CATEGORIES: ReadonlyArray<{ id: ArtSymbolCategory; label: string }> = [
  { id: 'all', label: 'Alle' },
  { id: 'school', label: 'Schule' },
  { id: 'symbols', label: 'Zeichen' },
  { id: 'everyday', label: 'Alltag' },
]

// Path-only SVGs keep the symbols crisp at every size in Electron, Windows and the web app.
const ART_SYMBOLS: readonly ArtSymbolDefinition[] = [
  { id: 'book', label: 'Buch', category: 'school', paths: ['M2 4.5A2.5 2.5 0 0 1 4.5 2H9a3 3 0 0 1 3 3v17a3 3 0 0 0-3-3H2Z', 'M22 4.5A2.5 2.5 0 0 0 19.5 2H15a3 3 0 0 0-3 3v17a3 3 0 0 1 3-3h7Z'] },
  { id: 'calculator', label: 'Rechner', category: 'school', paths: ['M5 2h14a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z', 'M7 6h10v4H7Z', 'M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01M16 18h.01'] },
  { id: 'flask', label: 'Labor', category: 'school', paths: ['M9 3h6', 'M10 3v6l-6.8 10.2A1.8 1.8 0 0 0 4.7 22h14.6a1.8 1.8 0 0 0 1.5-2.8L14 9V3', 'M6.5 17h11'] },
  { id: 'atom', label: 'Atom', category: 'school', paths: ['M12 12h.01', 'M19.1 4.9c2.8 2.8-1.1 11.1-6.2 16.2S1.5 18.3 4.9 14.9 16.3 1.5 19.1 4.9Z', 'M4.9 4.9c-2.8 2.8 1.1 11.1 6.2 16.2s11.4-2.8 8-6.2S7.7 1.5 4.9 4.9Z'] },
  { id: 'globe', label: 'Globus', category: 'school', paths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M2 12h20', 'M12 2a15.3 15.3 0 0 1 0 20', 'M12 2a15.3 15.3 0 0 0 0 20'] },
  { id: 'lightbulb', label: 'Idee', category: 'school', paths: ['M9 18h6', 'M10 22h4', 'M8.5 15.5A7 7 0 1 1 15.5 15.5C14.5 16.3 14 17 14 18h-4c0-1-.5-1.7-1.5-2.5Z'] },
  { id: 'pencil', label: 'Stift', category: 'school', paths: ['M4 20l4.2-1 11-11a2.1 2.1 0 0 0-3-3l-11 11Z', 'M14.8 6.2l3 3', 'M4 20l3-3'] },
  { id: 'laptop', label: 'Computer', category: 'school', paths: ['M4 4h16v12H4Z', 'M2 20h20', 'M8 20l1-4h6l1 4'] },
  { id: 'star', label: 'Stern', category: 'symbols', paths: ['M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5-4.7-4.6 6.5-.9Z'] },
  { id: 'heart', label: 'Herz', category: 'symbols', paths: ['M20.8 4.7a5.5 5.5 0 0 0-7.8 0L12 5.8l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.5a5.5 5.5 0 0 0 0-7.8Z'] },
  { id: 'check', label: 'Haken', category: 'symbols', paths: ['M20 6 9 17l-5-5'] },
  { id: 'warning', label: 'Warnung', category: 'symbols', paths: ['M10.3 3.7 2.5 18a2 2 0 0 0 1.8 3h15.4a2 2 0 0 0 1.8-3L13.7 3.7a2 2 0 0 0-3.4 0Z', 'M12 9v4', 'M12 17h.01'] },
  { id: 'info', label: 'Information', category: 'symbols', paths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M12 10v6', 'M12 7h.01'] },
  { id: 'question', label: 'Frage', category: 'symbols', paths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M9.5 9a2.7 2.7 0 1 1 4.5 2c-1.3 1-2 1.4-2 3', 'M12 17h.01'] },
  { id: 'flag', label: 'Markierung', category: 'symbols', paths: ['M5 22V3', 'M5 4h12l-2 4 2 4H5'] },
  { id: 'arrow', label: 'Pfeil', category: 'symbols', paths: ['M5 12h14', 'm13 6 6 6-6 6'] },
  { id: 'home', label: 'Haus', category: 'everyday', paths: ['m3 11 9-8 9 8', 'M5 10v11h14V10', 'M9 21v-7h6v7'] },
  { id: 'user', label: 'Person', category: 'everyday', paths: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M4 21a8 8 0 0 1 16 0'] },
  { id: 'users', label: 'Gruppe', category: 'everyday', paths: ['M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M2 21a7 7 0 0 1 14 0', 'M16 4a4 4 0 0 1 0 7', 'M18 21a6 6 0 0 0-4-5.6'] },
  { id: 'clock', label: 'Uhr', category: 'everyday', paths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M12 6v6l4 2'] },
  { id: 'calendar', label: 'Kalender', category: 'everyday', paths: ['M5 3v4M19 3v4', 'M3 6h18v15H3Z', 'M3 10h18'] },
  { id: 'camera', label: 'Kamera', category: 'everyday', paths: ['M14.5 5 13 3h-2L9.5 5H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Z', 'M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z'] },
  { id: 'music', label: 'Musik', category: 'everyday', paths: ['M9 18V5l11-2v13', 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M17 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z'] },
  { id: 'smile', label: 'Smiley', category: 'everyday', paths: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M8 9h.01M16 9h.01', 'M8 14a5 5 0 0 0 8 0'] },
  { id: 'chat', label: 'Sprechblase', category: 'everyday', paths: ['M21 15a4 4 0 0 1-4 4H8l-5 3 1.5-5A7.7 7.7 0 0 1 3 12a7 7 0 0 1 7-7h7a4 4 0 0 1 4 4Z'] },
]

const artSymbolIds = new Set<ArtSymbolId>(ART_SYMBOLS.map(({ id }) => id))
const artSymbolById = new Map<ArtSymbolId, ArtSymbolDefinition>(ART_SYMBOLS.map((symbol) => [symbol.id, symbol]))

const ArtSymbolPreview = ({ symbol, size = 24 }: { symbol: ArtSymbolDefinition; size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {symbol.paths.map((path, index) => <path key={`${symbol.id}-${index}`} d={path} />)}
  </svg>
)

const FigureGlyph = ({ paths, strokeWidth = 1.4 }: { paths: readonly string[]; strokeWidth?: number }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {paths.map((path, index) => <path key={index} d={path} />)}
  </svg>
)

/** Windows and Linux are the apps that place figures. The site and macOS keep the fixed stroke. */
const figureLineWidthControl = () => {
  const platform = window.fanotes?.platform
  return platform === 'win32' || platform === 'linux'
}

/** Parallel shift and "through two points" are desktop features (Windows, Linux); the site keeps the plain tools. */
const draftingParallelTools = () => {
  const platform = window.fanotes?.platform
  return platform === 'win32' || platform === 'linux'
}

type DraftingPick = { kind: 'ruler' | 'setSquare'; points: SheetPoint[]; tooClose?: boolean }

const figureParamText = (param: MathFigureParam, value: number) => {
  const shown = param.step >= 1 ? String(Math.round(value)) : String(Math.round(value * 100) / 100)
  return param.id === 'degrees' || param.id === 'yaw' || param.id === 'pitch' ? `${shown}°` : shown
}

const SPECIAL_INKS: ReadonlyArray<{ id: Exclude<InkEffect, 'solid'>; label: string; css: string; stops: ReadonlyArray<readonly [number, string]> }> = [
  { id: 'rainbow', label: 'Regenbogen', css: 'linear-gradient(90deg,#ff4d6d,#ffb13b,#e9e34a,#48ce87,#3aa8ff,#815cff,#e84dba)', stops: [[0, '#ff4d6d'], [.17, '#ffb13b'], [.34, '#e9e34a'], [.51, '#48ce87'], [.68, '#3aa8ff'], [.84, '#815cff'], [1, '#e84dba']] },
  { id: 'aurora', label: 'Aurora', css: 'linear-gradient(110deg,#68f6ca,#32b9ef,#7968f4,#e85bd2)', stops: [[0, '#68f6ca'], [.34, '#32b9ef'], [.68, '#7968f4'], [1, '#e85bd2']] },
  { id: 'sunset', label: 'Abendrot', css: 'linear-gradient(110deg,#ffcf59,#ff754e,#d84dba,#694ee8)', stops: [[0, '#ffcf59'], [.36, '#ff754e'], [.68, '#d84dba'], [1, '#694ee8']] },
  { id: 'ocean', label: 'Ozean', css: 'linear-gradient(110deg,#62ead5,#1eb6db,#2671df,#4036a9)', stops: [[0, '#62ead5'], [.36, '#1eb6db'], [.7, '#2671df'], [1, '#4036a9']] },
  { id: 'gold', label: 'Gold', css: 'linear-gradient(105deg,#7c5013,#f7d779,#b27620,#fff0a8,#8b5914)', stops: [[0, '#7c5013'], [.24, '#f7d779'], [.5, '#b27620'], [.76, '#fff0a8'], [1, '#8b5914']] },
  { id: 'silver', label: 'Silber', css: 'linear-gradient(105deg,#59616d,#f5f7fb,#8b929d,#ffffff,#626975)', stops: [[0, '#59616d'], [.24, '#f5f7fb'], [.5, '#8b929d'], [.76, '#ffffff'], [1, '#626975']] },
  { id: 'neon', label: 'Neon', css: 'linear-gradient(105deg,#45ffe6,#5e8bff,#db55ff,#ff4ba8)', stops: [[0, '#45ffe6'], [.34, '#5e8bff'], [.68, '#db55ff'], [1, '#ff4ba8']] },
]

const ART_PREFERENCES_KEY = 'fanotes.art-tools.v1'
const artBrushIds = new Set<ArtBrush>(ART_BRUSHES.map(({ id }) => id))
/** Brush ids a saved stroke may carry: the drawing brushes and the fill outline. */
const savedInkBrushIds = new Set<string>([...artBrushIds, FILL_BRUSH])
const inkEffectIds = new Set<InkEffect>(['solid', ...SPECIAL_INKS.map(({ id }) => id)])
const beautifyTestFlag = () => (window as unknown as { __beautifyTest?: boolean }).__beautifyTest === true
const isHandwritingStroke = (stroke: InkStroke) => stroke.purpose !== 'art'
const handwritingStrokes = (strokes: InkStroke[]) => strokes.filter(isHandwritingStroke)

const loadArtPreferences = () => {
  const fallback = { brush: 'fineliner' as ArtBrush, color: '#3478df', effect: 'solid' as InkEffect, width: 3, opacity: 1, symbolSize: 72, symbolRotation: 0, keepColor: false }
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(ART_PREFERENCES_KEY) ?? '{}') as Partial<typeof fallback> & { widths?: unknown }
    // Each brush keeps its own width: Marker 9 stays 9 after a round on Textmarker 22.
    const widths: Partial<Record<ArtBrush, number>> = {}
    if (raw.widths && typeof raw.widths === 'object') {
      for (const [id, value] of Object.entries(raw.widths as Record<string, unknown>)) {
        if (artBrushIds.has(id as ArtBrush) && Number.isFinite(Number(value)) && Number(value) > 0) widths[id as ArtBrush] = clamp(Number(value), PEN_WIDTH_MIN, 42)
      }
    }
    return {
      widths,
      brush: raw.brush && artBrushIds.has(raw.brush) ? raw.brush : fallback.brush,
      color: typeof raw.color === 'string' && /^#[\da-f]{6}$/iu.test(raw.color) ? raw.color : fallback.color,
      effect: raw.effect && inkEffectIds.has(raw.effect) ? raw.effect : fallback.effect,
      width: clamp(Number(raw.width) || fallback.width, PEN_WIDTH_MIN, 42),
      opacity: clamp(Number(raw.opacity) || fallback.opacity, .12, 1),
      symbolSize: clamp(Number(raw.symbolSize) || fallback.symbolSize, 20, 180),
      symbolRotation: clamp(Number(raw.symbolRotation) || fallback.symbolRotation, -180, 180),
      keepColor: raw.keepColor === true,
    }
  } catch {
    return { ...fallback, widths: {} as Partial<Record<ArtBrush, number>> }
  }
}

const drawPaper = (
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  style: PaperStyle,
  squareMm = 0,
) => {
  drawPaperBackground(context, width, height, style, squareMm)
}

const placedSymbolPaths = (stroke: Pick<InkStroke, 'figureId' | 'figureParams' | 'symbolId' | 'graphPaths'>): readonly string[] | undefined => {
  if (stroke.graphPaths?.length) return stroke.graphPaths
  if (isMathFigureId(stroke.figureId)) {
    const paths = mathFigurePaths(stroke.figureId, stroke.figureParams)
    if (paths.length) return paths
  }
  return stroke.symbolId ? artSymbolById.get(stroke.symbolId)?.paths : undefined
}

const drawInkStroke = (
  context: CanvasRenderingContext2D,
  stroke: InkStroke,
  width: number,
  height: number,
  smoothing: number,
  startSegment = 1,
  sourceWidth = SOURCE_WIDTH,
  layoutWidth = 0,
  endSegment = stroke.points.length,
  options?: InkPaintOptions,
) => paintInkStroke(
  context,
  {
    ...stroke,
    symbolPaths: placedSymbolPaths(stroke),
  },
  width,
  height,
  smoothing,
  startSegment,
  sourceWidth,
  layoutWidth,
  endSegment,
  options,
)

const renderDocument = (
  canvas: HTMLCanvasElement,
  strokes: InkStroke[],
  paperStyle: PaperStyle,
  smoothing: number,
  width: number,
  height: number,
  includePaper = true,
  sourceWidth = SOURCE_WIDTH,
  inkWindow: InkWindow = FULL_INK_WINDOW,
  layoutWidth = 0,
  band: { y: number; height: number } | null = null,
  squareMm = 0,
  coverage: MarkerCoverage | null = null,
  patch: { x: number; y: number; width: number; height: number } | null = null,
): MarkerCoverage | null => {
  const context = canvas.getContext('2d')
  if (!context) return null
  const span = inkWindowSpan(inkWindow)
  const virtualHeight = height / span
  const topPx = inkWindow.y0 * virtualHeight
  // A band paints only the rows a slice move exposed; the rest was copied.
  // A patch is the ink an erase removed. Clearing the whole bitmap would
  // damage the text under every tile of this overlay.
  const hole = patch && patch.width > 0 && patch.height > 0 ? patch : null
  const rowClip = band ?? { y: 0, height }
  const area = hole
    ? { x: hole.x, y: hole.y, width: hole.width, height: hole.height }
    : { x: 0, y: rowClip.y, width, height: rowClip.height }
  context.setTransform(1, 0, 0, 1, 0, 0)
  if (hole) context.clearRect(hole.x, hole.y, hole.width, hole.height)
  else if (band) context.clearRect(0, band.y, width, band.height)
  else context.clearRect(0, 0, canvas.width, canvas.height)
  if (includePaper && !band) {
    if (hole) {
      context.save()
      context.beginPath()
      context.rect(hole.x, hole.y, hole.width, hole.height)
      context.clip()
      drawPaper(context, width, height, paperStyle, squareMm)
      context.restore()
    } else {
      drawPaper(context, width, height, paperStyle, squareMm)
    }
  }
  context.save()
  context.beginPath()
  context.rect(area.x, area.y, area.width, area.height)
  context.clip()
  context.setTransform(1, 0, 0, 1, 0, -topPx)
  const filter = band ? inkBandWindow(Math.round(topPx), band, virtualHeight) : inkWindow
  const pagePatch = hole
    ? { x0: hole.x, y0: hole.y + topPx, x1: hole.x + hole.width, y1: hole.y + hole.height + topPx }
    : null
  const paintScale = inkStrokePaintScale(width, layoutWidth > 1 ? layoutWidth : sourceWidth)
  const hitsPagePatch = (stroke: InkStroke) => {
    if (!pagePatch) return true
    const box = strokeBitmapPatch(
      stroke.points,
      width,
      virtualHeight,
      inkStrokePaintMargin({ ...stroke, symbolPaths: placedSymbolPaths(stroke) }, paintScale),
    )
    return Boolean(box && bitmapPatchesTouch(box, pagePatch))
  }
  const visible = !pagePatch && !band && isFullInkWindow(inkWindow)
    ? strokes
    : strokes.filter((stroke) => strokeIntersectsWindow(stroke, filter) && hitsPagePatch(stroke))
  let active = coverage
  if (hole) {
    if (active && active.width === canvas.width && active.height === canvas.height) {
      clearMarkerCoverageRect(active, hole.x, hole.y, hole.width, hole.height)
    } else {
      active = null
    }
  } else if (!band) {
    // The mask is about 12 MB: keep one only while a marker or see-through stroke needs it.
    if (!visible.some(inkStrokeNeedsMarkerCoverage)) active = null
    else if (!active || active.width !== canvas.width || active.height !== canvas.height) active = createMarkerCoverage(canvas.width, canvas.height)
    else active.mask.fill(0)
  } else if (!active && visible.some(inkStrokeNeedsMarkerCoverage)) {
    // The old window had no such stroke, so an empty mask is exactly right.
    active = createMarkerCoverage(canvas.width, canvas.height)
  }
  const paintOptions = active ? { coverage: active, stamp: true } : undefined
  visible.forEach((stroke) => drawInkStroke(context, stroke, width, virtualHeight, smoothing, 1, sourceWidth, layoutWidth, stroke.points.length, paintOptions))
  context.restore()
  return active
}

type InkPaintSlice = {
  strokes: readonly InkStroke[]
  inkWindow: InkWindow
  pixelWidth: number
  pixelHeight: number
  sourceWidth: number
  layoutWidth: number
  paperStyle: PaperStyle
  smoothing: number
  squareMm: number
  includePaper: boolean
}

/** A heavy-page repaint in flight (see lib/inkRepaintJob). */
type InkPaintJob = {
  key: string
  strokes: readonly InkStroke[]
  /** Queued frame of the next slice; 0 when none is queued (a dead job). */
  frame: number
  /** True after the first slice clearRect'd the offscreen page. The job has not sealed anything. */
  cleared: boolean
  /** Offscreen page the slices paint into; the visible bitmap is swapped once, when it is full. */
  buffer: HTMLCanvasElement
  /** Pixel size of the page this job paints. The visible canvas takes it at the swap. */
  width: number
  height: number
  /** Marker coverage of the offscreen page; it replaces the visible one at the swap. */
  coverage: MarkerCoverage | null
}

/**
 * Paints a heavy page a few strokes at a time. The first call clears the
 * bitmap; later calls only add strokes, so a scroll frame can leave the job
 * running instead of starting over. `failed` means nothing could be painted
 * (no usable context): the page is not finished and must not be shown.
 */
const paintInkBudgetSlice = (
  canvas: HTMLCanvasElement,
  slice: InkPaintSlice,
  coverage: MarkerCoverage | null,
  from: number,
): InkSliceResult<MarkerCoverage> => {
  const context = canvas.getContext('2d')
  const strokes = slice.strokes
  if (!inkContextUsable(context)) return { next: from, coverage, failed: true }
  const span = inkWindowSpan(slice.inkWindow)
  const virtualHeight = slice.pixelHeight / span
  const topPx = slice.inkWindow.y0 * virtualHeight
  let active = coverage
  if (inkBudgetSliceClearsBitmap(from)) {
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, canvas.width, canvas.height)
    if (slice.includePaper) drawPaper(context, slice.pixelWidth, slice.pixelHeight, slice.paperStyle, slice.squareMm)
    if (!slice.strokes.some((stroke) => inkStrokeNeedsMarkerCoverage(stroke) && strokeIntersectsWindow(stroke, slice.inkWindow))) active = null
    else if (!active || active.width !== canvas.width || active.height !== canvas.height) active = createMarkerCoverage(canvas.width, canvas.height)
    else active.mask.fill(0)
  }
  let index = from
  context.save()
  try {
    context.beginPath()
    context.rect(0, 0, slice.pixelWidth, slice.pixelHeight)
    context.clip()
    context.setTransform(1, 0, 0, 1, 0, -topPx)
    const full = isFullInkWindow(slice.inkWindow)
    const paintOptions = active ? { coverage: active, stamp: true as const } : undefined
    const started = performance.now()
    let painted = 0
    while (index < strokes.length && frameBudgetOpen(started, performance.now(), painted)) {
      const stroke = strokes[index]
      index += 1
      painted += 1
      if (!stroke) continue
      if (!full && !strokeIntersectsWindow(stroke, slice.inkWindow)) continue
      drawInkStroke(context, stroke, slice.pixelWidth, virtualHeight, slice.smoothing, 1, slice.sourceWidth, slice.layoutWidth, stroke.points.length, paintOptions)
    }
  } finally {
    // A throwing stroke must not leave its clip and transform on a context the next job reuses.
    context.restore()
  }
  return { next: index, coverage: active }
}

/**
 * Move the painted slice by whole rows: copy what is still on the sheet,
 * then paint only the exposed band from the model. `copy` compositing
 * replaces the bitmap, so nothing from the old position is left behind.
 */
const shiftInkWindowBitmap = (canvas: HTMLCanvasElement, dy: number) => {
  if (dy === 0) return
  const context = canvas.getContext('2d')
  if (!context) return
  context.save()
  try {
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.globalCompositeOperation = 'copy'
    context.imageSmoothingEnabled = false
    context.drawImage(canvas, 0, dy)
  } finally {
    // `copy` must never outlive this move: the next stroke would replace the whole bitmap.
    context.restore()
  }
}

/** Viewport raster: the same whole-pixel copy on both axes; the uncovered strips are painted after. */
const shiftCanvasBitmap = (canvas: HTMLCanvasElement, dx: number, dy: number) => {
  if (dx === 0 && dy === 0) return
  const context = canvas.getContext('2d')
  if (!context) return
  context.save()
  try {
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.globalCompositeOperation = 'copy'
    context.imageSmoothingEnabled = false
    context.drawImage(canvas, dx, dy)
  } finally {
    context.restore()
  }
}

/**
 * Sheet ink is clamped to the 0–1 page. Ink hidden inside a collapsed section
 * is normalised to its own body box and may legitimately reach past it (a
 * stroke that ran into the next header), so that box is only bounded loosely.
 */
const safeInkStrokes = (value: unknown, fallbackColor: string, options: { clampToSheet?: boolean } = {}): InkStroke[] => (
  readSavedInkStrokes(value, fallbackColor, options, {
    symbolIds: artSymbolIds as ReadonlySet<string>,
    brushIds: savedInkBrushIds,
    effectIds: inkEffectIds as ReadonlySet<string>,
  }) as InkStroke[]
)

const safeMathSolverHistory = (value: unknown): MathSolverHistoryEntry[] => {
  if (!Array.isArray(value)) return []
  const actions = new Set<MathSolverAction>(['step', 'simplify', 'solve', 'expand', 'factor', 'calculate'])
  return value.slice(-24).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const raw = entry as Partial<MathSolverHistoryEntry>
    if (!raw.action || !actions.has(raw.action) || typeof raw.input !== 'string' || !Array.isArray(raw.output)) return []
    return [{
      action: raw.action,
      input: raw.input.slice(0, 512),
      output: raw.output.filter((item): item is string => typeof item === 'string').slice(0, 8),
      placement: raw.placement === 'same-line' ? 'same-line' : 'next-line',
      fontSize: clamp(Number(raw.fontSize) || 34, 18, 72),
      lineSpacing: clamp(Number(raw.lineSpacing) || 1.42, 1, 2.4),
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    }]
  })
}

const MATH_SOLVER_HISTORY_KEY = 'fanotes.math-solver-format.v1'

const sharedMathSolverHistory = () => {
  try {
    return safeMathSolverHistory(JSON.parse(globalThis.localStorage?.getItem(MATH_SOLVER_HISTORY_KEY) ?? '[]'))
  } catch {
    return []
  }
}

const saveSharedMathSolverHistory = (history: MathSolverHistoryEntry[]) => {
  try {
    globalThis.localStorage?.setItem(MATH_SOLVER_HISTORY_KEY, JSON.stringify(history.slice(-24)))
  } catch {
    // Per-document history still preserves formatting if browser storage is unavailable.
  }
}

const mathSolverActionLabel: Record<MathSolverAction, string> = {
  step: 'Nächster Schritt',
  simplify: 'Term vereinfachen',
  solve: 'Gleichung lösen',
  expand: 'Ausmultiplizieren',
  factor: 'Faktorisieren',
  calculate: 'Ausrechnen',
}

const continuationText = (result: MathSolverResult, placement: Exclude<MathSolverPlacement, 'auto'>) => {
  const lines = result.steps.map((step) => step.display)
  if (result.action === 'solve' || result.normalizedInput.includes('=') || placement === 'next-line' && lines.length > 1) {
    return lines.join('\n')
  }
  return `= ${lines.at(-1) ?? ''}`
}

const adaptMathTextToSamples = (value: string, samples: RecognitionResources['samples']) => {
  const labels = new Set(samples.flatMap((sample) => [sample.label, sample.labelId]))
  const hasDot = labels.has('·') || labels.has('operator_dot')
  const hasTimes = labels.has('×') || labels.has('operator_times')
  let adapted = value
  if (!hasDot) adapted = hasTimes ? adapted.replace(/·/gu, '×') : adapted.replace(/·/gu, '')
  if (!labels.has('√') && !labels.has('root')) adapted = adapted.replace(/√\(([^()]*)\)/gu, 'sqrt($1)')
  return adapted
}



const markdownFromSaveResult = (result: DrawingSaveResult, title: string) => {
  if (typeof result === 'string') {
    return result.startsWith('![') ? result : `![${title}](${result})`
  }
  if (!result) return ''
  if ('markdown' in result && result.markdown) return result.markdown
  const path = 'imageRelativePath' in result ? result.imageRelativePath : undefined
  return path ? `![${title}](${path.replaceAll(' ', '%20')})` : ''
}

/** Quiet time after the last late rescale of the sheet before the page is painted once more from the model. */
const INK_SETTLE_REPAINT_MS = 250


/** The docked pen toolbar has no visible scrollbar: a mouse wheel over a bar wider than its row scrolls it sideways, so the "Mehr" menu at its end stays reachable. */
const sidewaysWheelBars = new WeakSet<HTMLElement>()
const wheelScrollsSideways = (node: HTMLElement | null) => {
  if (!node || sidewaysWheelBars.has(node)) return
  sidewaysWheelBars.add(node)
  node.addEventListener('wheel', (event) => {
    if (event.deltaX !== 0 || event.deltaY === 0 || event.ctrlKey || node.scrollWidth <= node.clientWidth) return
    node.scrollLeft += event.deltaY
    event.preventDefault()
  }, { passive: false })
}

/** The longest a lasso drag or the eraser keeps a growing page waiting. */
const GESTURE_HOLDS_PAGE_MS = 60_000

export const DrawingBoard = memo(forwardRef<DrawingBoardHandle, DrawingBoardProps>(function DrawingBoard({
  settings,
  drawingId,
  title = 'Handschrift',
  liveNote = null,
  initialDrawingJson,
  packedInk = null,
  inkVersion,
  inkPageKey,
  externalInkSeq = 0,
  boardKey,
  notePath = null,
  onExternalInkRefused,
  takeCarriedInk,
  className = '',
  inline = false,
  inputActive = true,
  paneActive = true,
  inkPending = false,
  onSaveDrawing,
  onUnsavedInk,
  onInsertMarkdown,
  onSettingsChange,
  aiSettings,
  onDirtyChange,
  onInkActivity,
  onTrainingChanged,
  foreignErase,
  onHistoryStep,
  onNewStep,
  onOpenGlyphenWerk,
  onClose,
  pagePaperStyle,
  onPagePaperChange,
  confirmDestructive,
  sectionsEnabled = true,
  noteLinks,
  onNoteLinksExtent,
  textFields,
  onTextFieldsExtent,
  onBoxStepsExtent,
  onSectionTitleOut,
  onPlacesOfFile,
  onPageBoxApplied,
  onSectionFold,
}: DrawingBoardProps, forwardedRef) {
  const lineLanguage = settings.recognitionLanguage
  const recognitionLanguage = lineLanguage === 'de' ? 'de' : 'en'
  // Controls only: the board follows the camera through refs and a
  // subscription, so a wheel zoom does not rebuild this tree on every step.
  const paperView = usePaperViewController()
  const onSectionFoldRef = useRef(onSectionFold)
  onSectionFoldRef.current = onSectionFold
  const boardRef = useRef<HTMLElement | null>(null)
  useEffect(() => mountPenPointer(() => boardRef.current), [])
  useEffect(() => {
    const seen = (event: PointerEvent) => {
      if (event.pointerType === 'pen') lastPenNearRef.current = performance.now()
    }
    window.addEventListener('pointermove', seen, { capture: true, passive: true })
    window.addEventListener('pointerdown', seen, { capture: true, passive: true })
    return () => {
      window.removeEventListener('pointermove', seen, true)
      window.removeEventListener('pointerdown', seen, true)
    }
  }, [])
  const penContactTimerRef = useRef(0)
  const sawPenRef = useRef(false)
  const markPenContact = useCallback((active: boolean) => {
    if (penContactTimerRef.current) {
      window.clearTimeout(penContactTimerRef.current)
      penContactTimerRef.current = 0
    }
    const board = boardRef.current
    if (!board) return
    if (active) {
      sawPenRef.current = true
      board.dataset.penContact = '1'
      return
    }
    penContactTimerRef.current = window.setTimeout(() => {
      penContactTimerRef.current = 0
      sawPenRef.current = false
      delete boardRef.current?.dataset.penContact
    }, POST_PEN_IGNORE_MS)
  }, [])
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const committedCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const markerCoverageRef = useRef<MarkerCoverage | null>(null)
  const committedCanvasDirtyRef = useRef(true)
  /** Hole the next committed paint may clear, if the stroke list is still the one that was erased. */
  const committedPatchRef = useRef<{ rect: BitmapPatch; strokes: readonly InkStroke[] } | null>(null)
  const noteErasedInkRef = useRef<(before: readonly InkStroke[], after: readonly InkStroke[]) => void>(() => {})
  const canvasPixelSizeRef = useRef({ width: 0, height: 0, virtualHeight: 0, layoutWidth: 0, layoutHeight: 0, topPx: 0 })
  /** Paint-time slice as paper fractions; derived from inkWindowLayoutRef in redraw. */
  const inkWindowRef = useRef<InkWindow>(FULL_INK_WINDOW)
  /** The slice in paper layout px (null = whole sheet). Page growth does not move it. */
  const inkWindowLayoutRef = useRef<InkWindowLayout | null>(null)
  const inkWindowViewportRef = useRef(0)
  /** Live-layer slice in paper layout px (null = same box as the committed slice). */
  const liveWindowLayoutRef = useRef<InkLayoutBox | null>(null)
  /** Applied live bitmap: size and offset in the sheet's paint space (bitmap px). */
  const liveSliceRef = useRef<LiveInkSlice | null>(null)
  /** Pen sample (layout px) the next live-slice plan should keep covered. */
  const livePenHintRef = useRef<InkLayoutPoint | null>(null)
  /** What the committed bitmap holds right now, so a slice move can reuse it. */
  // `provisional`: a page grow under the pen moved the bitmap by a copy (see
  // lib/inkGrowRemap); it stands in until the pen lifts, then is repainted.
  const committedBitmapRef = useRef<{ key: string; topPx: number; provisional?: boolean } | null>(null)
  /** Set by a page grow mid-stroke for the redraw it runs: how the held bitmap maps onto the grown page. */
  const growRemapRef = useRef<{ from: InkBitmapGeometry; x: InkAxisMap; y: InkAxisMap } | null>(null)
  /** Heavy pages paint across frames. A scroll keeps this job; a new page replaces it. */
  const inkPaintJobRef = useRef<InkPaintJob | null>(null)
  const redrawRef = useRef<(measureLayout?: boolean) => void>(() => {})
  /** Repaints the whole page from the model once the sheet has stopped changing (see scheduleSettleRepaint). */
  const scheduleSettleRepaintRef = useRef<() => void>(() => {})
  /** Mask of a cancelled job, kept for the next one: an erase storm or a zoom restarts the job every frame. Never a mask the page shows. */
  const spareInkCoverageRef = useRef<MarkerCoverage | null>(null)
  /** The offscreen page of the heavy repaint: reused by size, freed after an idle spell and on unmount. */
  const inkBufferRef = useRef<InkBufferHolder<HTMLCanvasElement> | null>(null)
  if (!inkBufferRef.current) {
    inkBufferRef.current = createInkBufferHolder<HTMLCanvasElement>({
      create: () => document.createElement('canvas'),
      prepare: prepareInkBuffer,
      setTimer: (run, ms) => window.setTimeout(run, ms),
      clearTimer: (id) => window.clearTimeout(id),
      busy: () => Boolean(inkPaintJobRef.current),
      onRelease: () => { spareInkCoverageRef.current = null },
    })
  }
  /** False while a packed page is still becoming strokes, and until its first paint finishes. */
  const inkReadyRef = useRef(!inkPending)
  const inkPendingRef = useRef(inkPending)
  const [boardNote] = useState(() => (notePath === null ? {} : { notePath, noteTurn: noteMoveTurn() }))
  inkPendingRef.current = inkPending
  const inkHydratingRef = useRef(false)
  /**
   * Set while the heavy page this board just loaded has not shown its first
   * frame. Its paint then runs in one pass instead of the sliced heavy job:
   * the note is opening, there is nothing on screen to keep, and a sliced
   * paint left the ink blank for several frames after the note's text showed.
   * The pass waits for the frame callback before that first frame
   * (openPaintFrameRef): the layouts an open passes through before it would
   * each have painted the whole page, and the bitmap cache only holds the
   * last one.
   */
  const openPaintRef = useRef(false)
  const openPaintFrameRef = useRef(0)
  /** True inside the first frame's callback and the passes after it in that frame. */
  const openPaintNowRef = useRef(false)
  /**
   * A stored page was handed to this board and the load effect has not taken
   * it yet. The first layout pass grows the still-empty page to the sheet and
   * marks it dirty before that effect runs.
   */
  const inkLoadPendingRef = useRef(Boolean(initialDrawingJson))
  /** The stored page could not be read. The board stays read-only and never writes over it. */
  const inkLoadFailedRef = useRef(false)
  /**
   * The strokes in memory are not the stored page yet: it is still loading,
   * or it could not be read. Writing them would replace the note's ink with an
   * empty or partial page, so every save path asks this first.
   */
  const inkLoadBlocksSave = useCallback(() => inkSaveBlocked({
    loadPending: inkLoadPendingRef.current,
    hydrating: inkHydratingRef.current,
    failed: inkLoadFailedRef.current,
    // The 10 s read fallback lets the pen draw, but the note's page has not answered: nothing is written over it.
    readOutstanding: inkPendingRef.current,
  }), [])
  const onUnsavedInkRef = useRef(onUnsavedInk)
  onUnsavedInkRef.current = onUnsavedInk
  /** Drawn after the 10 s fallback, the note's page still not read: unsaved ink that cannot be written yet. */
  const drawnBeforePage = useCallback(() => inkPendingRef.current && strokesRef.current.length > 0, [])
  const drawingPayloadRef = useRef<() => DrawingSavePayload>(null as unknown as () => DrawingSavePayload)
  const inkOpenTokenRef = useRef(0)
  /**
   * A pen or mouse stroke that began while a packed page was still restoring. Its samples are kept and replayed
   * through the normal handlers once the page is ready, so the stroke lands on top of the restored ink
   * instead of vanishing. Touch is not kept: a finger there only pans.
   */
  const onDirtyChangeRef = useRef(onDirtyChange)
  onDirtyChangeRef.current = onDirtyChange
  const pendingInkPointerRef = useRef<Array<KeptGesture & { target: HTMLElement; plainPen?: boolean }>>([])
  const markInkReadyRef = useRef<() => void>(() => {})
  const flushPendingInkRef = useRef<() => void>(() => {})
  const plainPenRef = useRef<() => boolean>(() => true)
  const leaveRef = useRef<DrawingBoardHandle['leave']>(() => null)
  /** Ends the borrowing of the sheet by the picture or export under way. */
  const giveSheetBackRef = useRef<() => void>(() => {})
  const replayPointerRef = useRef<{ down: (event: ReactPointerEvent<HTMLElement>) => void; move: (event: ReactPointerEvent<HTMLElement>) => void; up: (event: ReactPointerEvent<HTMLElement> | PointerEvent) => void }>({ down: () => {}, move: () => {}, up: () => {} })
  useEffect(() => () => { for (const gesture of pendingInkPointerRef.current) gesture.stop(); pendingInkPointerRef.current = [] }, [])
  markInkReadyRef.current = () => {
    inkReadyRef.current = true
    boardRef.current?.removeAttribute('data-ink-restoring')
    if (pendingInkPointerRef.current.length) window.setTimeout(() => flushPendingInkRef.current(), 0)
  }
  flushPendingInkRef.current = () => {
    const gestures = pendingInkPointerRef.current
    if (!gestures.length || !inkReadyRef.current || exportingCanvasRef.current || restoringCanvasRef.current) return
    // Drawn with the pen, and the eraser or the lasso was picked while they waited: they are strokes all the same.
    if (gestures.some((gesture) => gesture.plainPen) && tool !== 'pen') {
      const picked = tool
      flushSync(() => { setTool('pen'); setSelectionMode(false) })
      flushPendingInkRef.current()
      setTool(picked)
      return
    }
    pendingInkPointerRef.current = []
    for (const gesture of gestures) gesture.stop()
    if (inkLoadFailedRef.current) {
      setNotice({ kind: 'error', text: 'Die gespeicherte Zeichnung konnte nicht gelesen werden.' })
      return
    }
    // The coalesced samples kept at press time are served (keepGesture).
    const replay = ({ event: native, coalesced }: { event: PointerEvent; coalesced: PointerEvent[] }, pending: { target: HTMLElement }) => {
      const nativeProxy: PointerEvent = new Proxy(native, {
        get: (event, key) => {
          if (key === 'getCoalescedEvents') return () => (coalesced.length ? coalesced : [nativeProxy])
          if (key === 'getPredictedEvents') return () => []
          const value = Reflect.get(event, key, event) as unknown
          return typeof value === 'function' ? value.bind(event) : value
        },
      })
      return new Proxy(nativeProxy, {
        get: (event, key) => {
          if (key === 'nativeEvent') return nativeProxy
          if (key === 'currentTarget') return pending.target
          return Reflect.get(event, key, event) as unknown
        },
      }) as unknown as ReactPointerEvent<HTMLElement>
    }
    // Every stroke of the restore window, in order: a word written while a heavy page opens keeps all its strokes.
    for (const gesture of gestures) {
      for (const entry of gesture.events) {
        if (entry.event.type === 'pointerdown') replayPointerRef.current.down(replay(entry, gesture))
        else if (entry.event.type === 'pointermove') replayPointerRef.current.move(replay(entry, gesture))
        else replayPointerRef.current.up(replay(entry, gesture))
      }
    }
  }
  /** Rust viewport raster: set once the flag is on and the module loaded; null keeps the slice bitmap. */
  const viewportRasterRef = useRef<ViewportRaster | null>(null)
  const viewportPlacementRef = useRef<ViewportRasterPlacement | null>(null)
  /** What the committed viewport bitmap shows, so a box move can shift it instead of repainting. */
  const viewportPaintedRef = useRef<ViewportRasterView | null>(null)
  const viewportSceneRef = useRef({ width: 0, height: 0, smoothing: Number.NaN })
  const viewportRasterReadyRef = useRef<() => void>(() => {})
  const inkWindowIdleRef = useRef<number | null>(null)
  const inkScrollFrameRef = useRef<number | null>(null)
  const resizeDebounceRef = useRef<number | null>(null)
  const resizeDirtyRef = useRef(false)
  const canvasQualityKeyRef = useRef('')
  const pointerBoundsRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null)
  const viewZoomRef = useRef(1)
  /**
   * Zoom a pinch or wheel preview has reached, once the ink was re-rastered
   * for it before the camera committed; null when the bitmap follows the
   * committed camera.
   */
  const previewRasterZoomRef = useRef<number | null>(null)
  /**
   * Zoom the committed bitmap was made for when it was kept from a resting
   * pinch at the commit (it is a little off the camera's); null once the
   * bitmap follows the camera again.
   */
  const keptRasterZoomRef = useRef<number | null>(null)
  /** Box of the committed canvas the next paint puts it at, and the sheet rows (layout px) it then shows. */
  const committedPlanRef = useRef<CommittedInkPlan | null>(null)
  /**
   * Sheet rows (layout px) the bitmap on screen shows, and of which drawing;
   * its CSS box is always this, never the plan of a paint still running.
   */
  const committedShownRef = useRef<{ top: number; bottom: number; drawing: string | null } | null>(null)
  /** Visible sheet rows (layout px) at the last slice measurement. */
  const inkVisibleRef = useRef<InkVisibleRange | null>(null)
  /** When a camera change outside a gesture last re-sliced or painted at once. */
  const looseZoomCoverAtRef = useRef(-Infinity)
  /** Set below, once the slice planner exists; the scroll listener above it calls through this. */
  const coverZoomPreviewRef = useRef<(zoom: number) => boolean>(() => false)
  /** Wall-clock until which a zoom gesture counts as still moving. */
  const zoomInFlightUntilRef = useRef(0)
  const zoomSettleTimerRef = useRef<number | null>(null)
  const zoomInFlight = useCallback(() => {
    if (performance.now() < zoomInFlightUntilRef.current) return true
    // The compositor preview is on before the store zoom changes. A pinch pan
    // in that window must not re-slice the ink on every frame.
    const paper = surfaceRef.current?.closest('.unified-paper') ?? boardRef.current?.closest('.unified-paper')
    const plane = paper?.closest('.paper-sheet-plane')
    return Boolean(plane?.classList.contains('is-zoom-gesture'))
  }, [])
  const viewRotationRef = useRef(0)
  const viewPanRef = useRef({ x: 0, y: 0 })
  const sourceHeightRef = useRef(WRITE_SLACK_HEIGHT)
  const sourceWidthRef = useRef(SOURCE_WIDTH)
  const sourceOriginXRef = useRef(0)
  const sourceOriginYRef = useRef(0)
  const visualGrowFrameRef = useRef<number | null>(null)
  const paintedLayoutRef = useRef({ w: 0, h: 0 })
  const leftRefusedForRef = useRef<object | null>(null)
  const inkExtentPaperRef = useRef<HTMLElement | null>(null)
  /** This page holds or held ink: the sheet below a document keeps the page's height (lib/inkSheetHeight.ts). */
  const inkHeldRef = useRef(false)
  const settleBlankSheetRef = useRef(() => {})
  const pendingGrowRemapRef = useRef<{
    prevH: number
    nextH: number
    prevW: number
    nextW: number
    prevLayoutH: number
    prevLayoutW: number
  } | null>(null)
  const commitPendingGrowRemapRef = useRef<(layoutW: number, layoutH: number) => boolean>(() => false)
  const applyInkExtentStylesRef = useRef<(height: number, width: number) => void>(() => {})
  const catchUpPaintedLayoutRef = useRef<() => boolean>(() => false)
  /**
   * PDF notes: the page layout the ink's sheet pixels belong to (lib/pdfInkSheet.ts), null until the pages were
   * measured. `pdfSavedInkRef` holds a loaded page whose frame is still to be worked out from its `pdfLayout`.
   */
  const pdfSheetFrameRef = useRef<PdfSheetFrame | null>(null)
  const pdfSavedInkRef = useRef<{ sourceWidth: number; sourceHeight: number; ink: unknown } | null>(null)
  const reanchorPdfInkRef = useRef<() => boolean>(() => false)
  const movePdfInkIntoFrameRef = useRef<(documentJson: string, strokes: InkStroke[]) => boolean>(() => false)

  const activePointerTargetRef = useRef<Element | null>(null)
  /** Last pointer id we successfully called setPointerCapture for (may outlive activePointerRef on Wayland glitches). */
  const lastCapturedPointerIdRef = useRef<number | null>(null)
  const lastPointerTypeRef = useRef<string>('mouse')
  const exportCacheRef = useRef<{ key: string; imageData: string } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const strokesRef = useRef<InkStroke[]>([])
  const activeStrokeRef = useRef<InkStroke | null>(null)
  const activePointerRef = useRef<number | null>(null)
  const inkSessionRef = useRef<InkPointerSessionSnapshot | null>(null)
  // Eraser-mapped pen button held over the sheet, and whether the live gesture
  // is such a button erase. That gesture survives tip lifts and hover moves.
  const penEraserHoldRef = useRef<PenEraserHold | null>(null)
  const buttonEraserGestureRef = useRef(false)
  const pendingSolverTapRef = useRef<PendingSolverTap | null>(null)
  const solverDoubleTapPointRef = useRef<Pick<StrokePoint, 'x' | 'y'> | null>(null)
  const mathSolverRunRef = useRef(0)
  const mathCorrectionRunRef = useRef(0)
  const selectionStartRef = useRef<StrokePoint | null>(null)
  const recognitionStrokesRef = useRef<InkStroke[] | null>(null)
  const recognizeLatestRef = useRef<(requestedMode?: RecognitionPreference, scopedStrokes?: InkStroke[]) => Promise<void>>(async () => {})
  const gestureToolRef = useRef<DrawingTool>('pen')
  const beforeGestureRef = useRef<InkStroke[]>([])
  const gestureChangedRef = useRef(false)
  const undoRef = useRef<InkStroke[][]>([])
  /** History entries that stand for a section resize or move: applying one moves that body's bottom edge (`header`: that section's own header) by `deltaPx`. */
  const resizeStepsRef = useRef(new WeakMap<InkStroke[], SectionShiftStep>())
  const redoRef = useRef<InkStroke[][]>([])
  const foreignEraseRef = useRef(foreignErase)
  foreignEraseRef.current = foreignErase
  const onHistoryStepRef = useRef(onHistoryStep)
  onHistoryStepRef.current = onHistoryStep
  const onNewStepRef = useRef(onNewStep)
  onNewStepRef.current = onNewStep
  const endInkRedo = useCallback(() => {
    redoRef.current = []
    onNewStepRef.current?.()
  }, [])
  /** Foreign erase step of an undo or redo entry (see ForeignEraseHost). */
  const foreignStepsRef = useRef(new WeakMap<InkStroke[], number>())
  /** Undo and redo entries that stand for an inserted conversion (the text in the note, the ink it took off the page). */
  const conversionStepsRef = useRef(new WeakMap<InkStroke[], ConversionStep>())
  /** Text that has to be in the file before this board may write a page without the ink it was read from. */
  const textFirstRef = useRef<(() => Promise<boolean>) | null>(null)
  /** Undone conversions whose text still stands in the note: it only goes once their ink is in the file. */
  const textAfterRef = useRef<ConversionStep[]>([])
  /** Insertions under way: their text is being saved, their ink still has to leave the page. */
  const insertingRef = useRef(0)
  /**
   * The app writes this page itself (`hold`): saves wait for `ended`, and the board takes pen strokes only. `carried`: those
   * that are not in the file, for the board that comes next.
   */
  const heldRef = useRef<{ ended: Promise<void>; end: () => void; carried: CarriedInk<InkStroke> } | null>(null)
  /** Set by `handOver`: the file is newer than this board, which must not write any more. */
  const handedOverRef = useRef<((ink: CarriedInk<InkStroke>) => void) | null>(null)
  const inkFrameRef = useRef<InkFrame | null>(null)
  /** Strokes begun during a step of an inserted note, each with the sheet box its fractions belong to. */
  const stepInkRef = useRef(new Map<InkStroke, { w: number; h: number }>())
  const inkWriteRef = useRef<Promise<unknown>>(Promise.resolve())
  const takeCarriedInkRef = useRef(takeCarriedInk)
  takeCarriedInkRef.current = takeCarriedInk
  const loadedDepthRef = useRef({ undo: 0, redo: 0 })
  const joinCarriedInkRef = useRef<(own?: CarriedInk<InkStroke>) => void>(() => undefined)
  const drawFrameRef = useRef<number | null>(null)
  const activeRenderedPointCountRef = useRef(0)
  const liveCanvasHasInkRef = useRef(false)
  // Paint-space box of last frame's volatile tail (the newest segment plus the
  // predicted continuation). It is cleared and repaired before the next paint.
  const liveVolatileRectRef = useRef<LiveInkRect | null>(null)
  // Device-space box of everything on the live layer since the last wipe.
  const liveInkBoundsRef = useRef<LiveInkRect | null>(null)
  // Point count and prediction presence of the last live paint: an input
  // event that added nothing (all samples filtered) needs no repaint.
  const liveTailRef = useRef<{ count: number; predicted: boolean }>({ count: 0, predicted: false })
  // Opaque coverage of the open see-through stroke. New samples append; the
  // visible layer is not stroked from the first point again.
  const liveTranslucentRef = useRef<LiveTranslucentSession | null>(null)
  const lastPenContactRef = useRef(0)
  /** Last time any pen event (hover included) was seen: a touch right after it is a palm. */
  const lastPenNearRef = useRef(0)
  const tabletPanRef = useRef<{
    pointerId: number
    x: number
    y: number
    pointerType: string
    samples: FingerPanSample[]
  } & QuickMenuPanState | null>(null)
  const openPenQuickMenuRef = useRef<(x: number, y: number, pointerId: number) => void>(() => {})
  const fingerPanFlingRef = useRef(0)
  const lastFingerPanAtRef = useRef(0)
  const undoNowRef = useRef<() => void>(() => {})
  // The pen's buttons for the tablet in use: the shared bindings with that tablet's profile on top.
  const detectedTabletModel = useSyncExternalStore(subscribeDetectedTablet, getDetectedModelId, () => null)
  const effectiveButtons = useMemo(
    () => effectiveTabletButtons(settings.tabletButtons, settings.penBindings, activeProfileId(settings.penBindings, detectedTabletModel)),
    [detectedTabletModel, settings.penBindings, settings.tabletButtons],
  )
  const effectiveButtonsRef = useRef(effectiveButtons)
  effectiveButtonsRef.current = effectiveButtons
  const stickyPanRef = useRef(false)
  const penCommandsRef = useRef<Record<string, () => void>>({})
  const redoNowRef = useRef<() => void>(() => {})
  const shapeDwellTimerRef = useRef<number | null>(null)
  const shapeLastMoveAtRef = useRef(0)
  const shapeSnappedRef = useRef(false)
  // Where the pen touched down for the stroke in progress, and the straightened line that still follows the pen.
  const penDownRef = useRef<{ x: number; y: number } | null>(null)
  const lineFollowRef = useRef<LineFollow | null>(null)
  // The freehand stroke a held-still tidy replaced: one undo brings it back.
  const tidiedRawRef = useRef<InkStroke | null>(null)
  /** The freehand stroke a hold just replaced, until the next sample shows that the pen really rested. */
  const heldRawRef = useRef<{ stroke: InkStroke; lastMoveAt: number } | null>(null)
  /**
   * The stroke the silence guard ended although no lift was seen. It is on the page like any other; if the same tip moves on
   * without having left the sheet, the stroke goes on where it stopped. `stroke` is null for the eraser, which just starts anew.
   */
  const pausedInkRef = useRef<{
    pointer: PausedInkPointer
    stroke: InkStroke | null
    undoTop: InkStroke[] | undefined
    undoSteps: number
    snapped: boolean
    lineFollow: LineFollow | null
    tidiedRaw: InkStroke | null
    heldRaw: { stroke: InkStroke; lastMoveAt: number } | null
    lastMoveAt: number
    draftingLock: typeof draftingLockRef.current
  } | null>(null)
  /** The part of a resumed stroke that is on the page already; the whole stroke takes its place when the pen lifts. */
  const resumedInkRef = useRef<InkStroke | null>(null)
  const mountedRef = useRef(true)
  const resourcesRef = useRef<RecognitionResources | null>(null)
  const recognitionRunRef = useRef(0)
  const contextualLearningRunRef = useRef(0)
  const revisionRef = useRef(0)
  const inkRevisionRef = useRef(0)
  const dirtyRef = useRef(false)
  /** When the page first became dirty since the last write started; caps how long autosave may wait for a pause. */
  const dirtySinceRef = useRef<number | null>(null)
  /** A canvas PDF is borrowing the live sheet. Saves and the dirty flag wait. */
  const exportingCanvasRef = useRef(false)
  /**
   * Remote strokes (sync, live share) that arrive while an export borrows the sheet. runOpenSheet puts its saved
   * model back when it is done, which would erase anything applied meanwhile, so they wait and are applied to the
   * restored model (see finishCanvasExport).
   */
  const afterExportRef = useRef<Array<() => void>>([])
  /** The model is restored. Page grows wait until the folds are back and we paint. */
  const restoringCanvasRef = useRef(false)
  const exportGateRef = useRef<Promise<void>>(Promise.resolve())
  const exportReleaseRef = useRef<() => void>(() => {})
  const exportScrollRef = useRef<{ top: number; left: number } | null>(null)
  const exportPlaneTransformRef = useRef<{ transform: string; origin: string } | null>(null)
  const saveLatestRef = useRef<() => Promise<void>>(async () => {})
  const searchTranscriptRef = useRef('')
  const transcriptUpdatedAtRef = useRef<string | null>(null)
  const indexedStrokeCountRef = useRef(0)
  const transcriptNeedsFullRebuildRef = useRef(false)
  /** The user changed ink of this page since it was opened: only then may a reading for the search go into the note. */
  const inkEditedRef = useRef(false)
  /** The user changed something on this page: a stroke, a section or its title, a layer. False while only the sheet's height or another device did. */
  const pageEditedRef = useRef(false)
  /** Name of the ink as the file holds it (`inkReadingKey`), taken before the layout moves a point. */
  const openedInkKeyRef = useRef<Promise<string> | null>(null)
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const queuedSaveCountRef = useRef(0)
  const saveRetryTimerRef = useRef<number | null>(null)
  const createdAtRef = useRef(new Date().toISOString())
  const initialColorRef = useRef(settings.penColor)
  const drawingIdRef = useRef(drawingId)
  const loadedDrawingIdRef = useRef<string | null | undefined>(undefined)
  /** Drawing JSON already applied for `loadedDrawingIdRef`, so a later payload can add strokes. */
  const loadedDrawingJsonRef = useRef<string | null>(null)
  /** The columns of the page `loadedDrawingJsonRef` names (a plain page has none). */
  const loadedPackedRef = useRef<PackedInk | null>(null)
  /**
   * How far the model has been scaled since the board loaded its page (the sheet's first measure, a growth, a resize), as a
   * running product. `baseScaleRef` is that product when the page `loadedDrawingJsonRef` names was made (the load, this
   * board's own save, a page it took): strokes that arrive in that page's frame are scaled by the change since.
   * `authoredScaleRef` is the product when the last save was handed over.
   */
  const frameScaleRef = useRef<ModelMap>({ x: 1, y: 1, bx: 0, by: 0 })
  const baseScaleRef = useRef<ModelMap>({ x: 1, y: 1, bx: 0, by: 0 })
  const authoredScaleRef = useRef<ModelMap>({ x: 1, y: 1, bx: 0, by: 0 })
  // The base page is what this board saved (the file keeps it with a whole-pixel page box), not a file it read.
  const baseIsOwnSaveRef = useRef(false)
  // The version of the file this board's strokes come from. It moves with the strokes: a page that arrived counts once it is taken.
  const inkVersionRef = useRef<string | undefined>(inkVersion === null ? '' : inkVersion)
  /** This board's page among those that wait to be saved, and those of them it has taken in: they are saved with it. */
  const [pageKey] = useState(newPageKey)
  const pageHoldsRef = useRef<string[]>([])
  const takeInkVersion = () => {
    inkVersionRef.current = inkVersion ?? undefined
    if (inkPageKey && !pageHoldsRef.current.includes(inkPageKey)) pageHoldsRef.current = [...pageHoldsRef.current, inkPageKey]
  }
  // A note without handwriting is known by this board from the moment it was read, whatever has its name later. A PDF with pages
  // beside it begins with a page made of both, and says nothing here.
  useEffect(() => { if (inkPending || !inkVersion) beginWithoutInk(pageKey, notePath ?? undefined, inkPending) }, [inkPending, inkVersion, notePath, pageKey])
  /** The undo and redo steps carry entries in these maps (keyed by the step's array); an array made again takes them along. */
  const externalInkSeqRef = useRef(externalInkSeq)
  externalInkSeqRef.current = externalInkSeq
  const handledExternalSeqRef = useRef(externalInkSeq)
  const onExternalInkRefusedRef = useRef(onExternalInkRefused)
  onExternalInkRefusedRef.current = onExternalInkRefused
  const externalInkTimerRef = useRef(0)
  useEffect(() => () => window.clearTimeout(externalInkTimerRef.current), [])
  /** The last snapshot this board wrote; the session echoes it back after the save. */
  const authoredSaveRef = useRef<AuthoredInkSave | null>(null)
  /** The last pages this board saved, oldest first, until the app hands them back: the next save can be on its way by then. */
  const pagesSavedRef = useRef<Array<{ drawingJson: string; scale: ModelMap }>>([])
  const mathSolverHistoryRef = useRef<MathSolverHistoryEntry[]>([])

  const [initialArtPreferences] = useState(loadArtPreferences)
  const [initialToolMemory] = useState(loadToolMemory)
  // The board of the same note, made again by a step of an inserted note, goes on with the lasso (other boards open with the pen).
  const [keepsLasso] = useState(() => insertStep.running && insertStep.lasso)
  const [tool, setTool] = useState<DrawingTool>(keepsLasso ? 'select' : initialToolMemory.tool)
  // Which tools get used feeds the opt-in usage statistics (`tool.<name>` counters).
  // Only real switches count: opening a note with its remembered tool is not a use.
  const recordedToolRef = useRef(tool)
  useEffect(() => {
    if (recordedToolRef.current === tool) return
    recordedToolRef.current = tool
    diagnosticLog.record({ at: Date.now(), kind: 'tool', tool })
  }, [tool])
  const [inkMode, setInkMode] = useState<InkMode>(initialToolMemory.inkMode)
  const [artPanelOpen, setArtPanelOpen] = useState(false)
  /** Tap modes on top of the pen: fill an enclosed area, or mark the middle of two points. */
  const [tapTool, setTapTool] = useState<'fill' | 'midpoint' | null>(null)
  const tapToolRef = useRef<'fill' | 'midpoint' | null>(null)
  const toolBodyUnderPointerRef = useRef<(native: PointerEvent) => boolean>(() => false)
  const [midpointA, setMidpointA] = useState<{ x: number; y: number } | null>(null)
  const midpointARef = useRef<{ x: number; y: number } | null>(null)
  const [midpointHover, setMidpointHover] = useState<{ x: number; y: number } | null>(null)
  /** Centres of the marks this session made; later taps snap to them. */
  const midpointCentresRef = useRef<Array<{ x: number; y: number }>>([])
  const tapActionRef = useRef<(point: StrokePoint, pointerId: number) => boolean>(() => false)
  const midpointHoverRef = useRef<(event: PointerEvent) => void>(() => undefined)
  const [penQuickMenu, setPenQuickMenu] = useState<{ x: number; y: number; pointerId: number } | null>(null)
  const [artStudioTab, setArtStudioTab] = useState<ArtStudioTab>('brushes')
  const [artBrush, setArtBrush] = useState<ArtBrush>(initialArtPreferences.brush)
  const [artColor, setArtColor] = useState(initialArtPreferences.color)
  const [artEffect, setArtEffect] = useState<InkEffect>(initialArtPreferences.effect)
  const [artWidth, setArtWidth] = useState(initialArtPreferences.width)
  const artBrushWidthsRef = useRef<Partial<Record<ArtBrush, number>>>({ ...initialArtPreferences.widths, [initialArtPreferences.brush]: initialArtPreferences.width })
  const [artOpacity, setArtOpacity] = useState(initialArtPreferences.opacity)
  const [markerKeepColor, setMarkerKeepColor] = useState(initialArtPreferences.keepColor)
  const [artSymbolCategory, setArtSymbolCategory] = useState<ArtSymbolCategory>('all')
  const [artSymbolId, setArtSymbolId] = useState<ArtSymbolId | null>(
    initialToolMemory.symbolId && artSymbolIds.has(initialToolMemory.symbolId as ArtSymbolId)
      ? initialToolMemory.symbolId as ArtSymbolId
      : null,
  )
  const [artSymbolSize, setArtSymbolSize] = useState(initialArtPreferences.symbolSize)
  const [artSymbolRotation, setArtSymbolRotation] = useState(initialArtPreferences.symbolRotation)
  const [figureLibraryOpen, setFigureLibraryOpen] = useState(false)
  const [figureId, setFigureId] = useState<MathFigureId>(initialToolMemory.figureId)
  const [figureParams, setFigureParams] = useState<Record<string, number>>(initialToolMemory.figureParams)
  const [figureSize, setFigureSize] = useState(initialToolMemory.figureSize)
  const [figureRotation, setFigureRotation] = useState(initialToolMemory.figureRotation)
  const [figureLineWidth, setFigureLineWidth] = useState(initialToolMemory.figureLineWidth)
  const [figureGroup, setFigureGroup] = useState<MathFigureGroup | 'points'>(initialToolMemory.figureGroup)
  // "Punkte" tab of the figure library: dots tapped on a grid, placed on the page as ink lines.
  const [pointDrawing, setPointDrawing] = useState<PointDrawing>(() => emptyPointDrawing())
  const [pointPen, setPointPen] = useState<PointPenState>({ lifted: true })
  const pointDrawingRef = useRef(pointDrawing)
  pointDrawingRef.current = pointDrawing
  // Drawings of the other grid kind, kept for the session so switching the grid never loses lines.
  const pointStashRef = useRef<PointDrawingStash>({})
  const [graphPanelOpen, setGraphPanelOpen] = useState(false)
  const [graphExpression, setGraphExpression] = useState(DEFAULT_GRAPH_EXPRESSION)
  const [graphXMin, setGraphXMin] = useState(DEFAULT_GRAPH_X_MIN)
  const [graphXMax, setGraphXMax] = useState(DEFAULT_GRAPH_X_MAX)
  const graphPlaceRef = useRef<FunctionGraphStamp | null>(null)
  const graphPanelOpenRef = useRef(false)
  const [laserColorId, setLaserColorId] = useState(loadLaserColorId)
  const laserColorIdRef = useRef(laserColorId)
  laserColorIdRef.current = laserColorId
  const [penColor, setPenColor] = useState(settings.penColor)
  const [recentColors, setRecentColors] = useState<string[]>(readRecentColors)
  const [penWidth, setPenWidth] = useState(settings.penWidth)
  const [paperStyle, setPaperStyle] = useState(pagePaperStyle ?? settings.paperStyle)
  const [sourceHeight, setSourceHeight] = useState(WRITE_SLACK_HEIGHT)
  const [sourceWidth, setSourceWidth] = useState(SOURCE_WIDTH)
  const [viewZoom, setViewZoom] = useState(1)
  const [viewRotation, setViewRotation] = useState(0)
  const [viewPan, setViewPan] = useState({ x: 0, y: 0 })
  const [eraserSize, setEraserSize] = useState(initialToolMemory.eraserSize)
  const [eraserMode, setEraserMode] = useState<EraserMode>(initialToolMemory.eraserMode)

  viewZoomRef.current = viewZoom
  viewRotationRef.current = viewRotation
  viewPanRef.current = viewPan
  sourceHeightRef.current = sourceHeight
  sourceWidthRef.current = sourceWidth
  /** The drawn box of a figure, symbol or graph stamp (one point drawn at a size); null for other strokes. */
  const inkExtentOf = useCallback((stroke: InkStroke) => inkStampExtent(
    stroke,
    { width: sourceWidthRef.current, height: sourceHeightRef.current },
    placedSymbolPaths(stroke),
  ), [])
  const [revision, setRevision] = useState(0)
  const [transcriptRevision, setTranscriptRevision] = useState(0)
  const [openedRevision, setOpenedRevision] = useState(0)
  const [isDirty, setIsDirty] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isRecognizing, setIsRecognizing] = useState(false)
  const [recognitionProgress, setRecognitionProgress] = useState<{ done: number; total: number } | null>(null)
  const recognitionProgressAtRef = useRef(0)
  const [isImporting, setIsImporting] = useState(false)
  const [isResettingTraining, setIsResettingTraining] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  useEffect(() => {
    const delay = inkNoticeAutoClearDelayMs(notice)
    if (delay == null) return undefined
    const timer = window.setTimeout(() => {
      setNotice((current) => applyInkNoticeOp({
        notice: current,
        clearAt: inkNoticeAutoClearDelayMs(current) == null ? null : 0,
      }, { type: 'tick', now: Date.now() }).notice)
    }, delay)
    return () => window.clearTimeout(timer)
  }, [notice])
  const [mode, setMode] = useState<RecognitionPreference>(settings.recognitionMode)
  const [recognizedMode, setRecognizedMode] = useState<RecognitionMode>(
    settings.recognitionMode === 'auto' ? settings.lastRecognitionMode : settings.recognitionMode,
  )
  const [conversionLeftOut, setConversionLeftOut] = useState<ConversionExtras>({ words: 0, drawing: false, include: {} })
  const [automaticResult, setAutomaticResult] = useState<Pick<AutomaticRecognitionResult, 'confidence' | 'reason' | 'textScore' | 'mathScore'> | null>(null)
  const [tokens, setTokens] = useState<RecognitionToken[]>([])
  const [correction, setCorrection] = useState('')
  const correctionRef = useRef('')
  correctionRef.current = correction
  // The ink changed or the user emptied the text: what is typed there now is no reading of the page.
  useEffect(() => { if (!correction) pageConversionRef.current = null }, [correction])
  const [wholeFormulaResult, setWholeFormulaResult] = useState(false)
  /** The ink reading behind the current conversion: its lines and strokes become training lines on insert. */
  const inkConversionRef = useRef<{ result: InkRecognitionResult; strokes: Stroke[] } | null>(null)
  /** The page as the conversion on the card read it, and which of its strokes are in the text (by their place in the list). */
  const convertedInkRef = useRef<{ page: InkStroke[]; read: Set<number>; whole: boolean } | null>(null)
  /** What the conversion on the card read, when it read the whole page as text; null for a selection, a formula or typed text. */
  const pageConversionRef = useRef<ConversionReading | null>(null)
  /**
   * A line of the text on the card was sent to the AI provider: the card no longer says that everything is local, until a new
   * reading replaces that text. Counts only while the card holds text: a stroke, a selection or another mode empties it before.
   */
  const [aiAsked, setAiAsked] = useState(false)
  const [conversionOpen, setConversionOpen] = useState(false)
  const [textToHandwritingOpen, setTextToHandwritingOpen] = useState(false)
  const [mathSolverEnabled, setMathSolverEnabled] = useState(false)
  const [marginTranscript, setMarginTranscript] = useState('')
  /** What the E key returns to when it toggles the eraser off. */
  const eraserReturnRef = useRef<'writing' | 'drawing'>('writing')
  const [mathSolverSelection, setMathSolverSelection] = useState<MathSolverSelection | null>(null)
  const [mathSolverInput, setMathSolverInput] = useState('')
  const [mathSolverVariable, setMathSolverVariable] = useState('')
  const [mathSolverPlacement, setMathSolverPlacement] = useState<MathSolverPlacement>(initialToolMemory.mathPlacement)
  const [isMathSolving, setIsMathSolving] = useState(false)
  const [mathCorrectorEnabled, setMathCorrectorEnabled] = useState(false)
  const [mathCorrectionSession, setMathCorrectionSession] = useState<MathCorrectionSession | null>(null)
  const [selectionMode, setSelectionMode] = useState(keepsLasso)
  // A tap mode only lives on the plain pen: any other tool, the lasso, a stamp or a panel ends it.
  useEffect(() => {
    if (tapTool && (tool !== 'pen' || selectionMode || artSymbolId || figureLibraryOpen || graphPanelOpen)) setTapTool(null)
  }, [artSymbolId, figureLibraryOpen, graphPanelOpen, selectionMode, tapTool, tool])
  useEffect(() => {
    if (tapTool === 'midpoint') return
    midpointARef.current = null
    setMidpointA(null)
    setMidpointHover(null)
  }, [tapTool])
  /** Collapsible sections, kept sorted by header top. The ref is what callbacks read; the state renders the bands. */
  const sectionsRef = useRef<InkSection<InkStroke>[]>([])
  /** Stored with the sections of this page and not readable here: every save writes it back. */
  const sectionLeftoversRef = useRef<SectionLeftovers | null>(null)
  const [sections, setSections] = useState<InkSection<InkStroke>[]>([])
  // Keyboard mode makes this board inert, so the title and the edge handles are portaled onto the paper.
  const [sectionTitleHost, setSectionTitleHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const host = inline ? (boardRef.current?.closest('.unified-paper') as HTMLElement | null) : null
    setSectionTitleHost((current) => current === host ? current : host)
  }, [inline])
  /** The next tap on the sheet inserts a section or a subsection header there. */
  const [sectionPlacing, setSectionPlacing] = useState<null | 'section' | 'subsection'>(null)
  const sectionPlacingRef = useRef<null | 'section' | 'subsection'>(null)
  sectionPlacingRef.current = sectionPlacing
  const [mergePicking, setMergePicking] = useState(false)
  const [mergePickIds, setMergePickIds] = useState<string[]>([])
  const mergePlan = useMemo(
    () => (mergePicking ? planMergeSections(sections, mergePickIds) : null),
    [mergePickIds, mergePicking, sections],
  )
  const mergeKeeperId = useMemo(() => {
    if (!mergePicking) return null
    if (mergePlan) return mergePlan.keeperId
    let keeper: InkSection<InkStroke> | null = null
    for (const section of sections) {
      if (!mergePickIds.includes(section.id)) continue
      if (!keeper || section.top.y < keeper.top.y) keeper = section
    }
    return keeper?.id ?? null
  }, [mergePickIds, mergePicking, mergePlan, sections])
  useEffect(() => {
    if (!mergePicking) return
    setMergePickIds((current) => {
      const next = current.filter((id) => sections.some((section) => section.id === id))
      return next.length === current.length ? current : next
    })
  }, [mergePicking, sections])
  const sectionGuideRef = useRef<HTMLDivElement | null>(null)
  const [selectionPurpose, setSelectionPurpose] = useState<SelectionPurpose>(keepsLasso ? 'edit' : 'conversion')
  const [selectionRect, setSelectionRect] = useState<SelectionRect | null>(null)
  const [selectionLoop, setSelectionLoop] = useState<LassoPoint[]>([])
  const selectionLoopRef = useRef<LassoPoint[] | null>(null)
  const [rulerPose, setRulerPose] = useState<DraftingPose | null>(null)
  const [setSquarePose, setSetSquarePose] = useState<DraftingPose | null>(null)
  const [compassPose, setCompassPose] = useState<CompassPose | null>(null)
  const [inkToolbarHost, setInkToolbarHost] = useState<HTMLElement | null>(null)
  const [draftingReadout, setDraftingReadout] = useState<DraftingReadout | null>(null)
  const [draftingSettings, setDraftingSettings] = useState<DraftingSettings>(() => loadDraftingSettings())
  const [activeDraftingKind, setActiveDraftingKind] = useState<DraftingKind | null>(null)
  const rulerPoseRef = useRef<DraftingPose | null>(null)
  const setSquarePoseRef = useRef<DraftingPose | null>(null)
  const compassPoseRef = useRef<CompassPose | null>(null)
  const draftingLockRef = useRef<{ kind: DraftingKind; edgeIndex: number } | null>(null)
  const draftingReadoutRef = useRef<DraftingReadout | null>(null)
  const draftingReadoutAtRef = useRef(0)
  const draftingSettingsRef = useRef(draftingSettings)
  const activeDraftingKindRef = useRef<DraftingKind | null>(null)
  const [draftingPick, setDraftingPickState] = useState<DraftingPick | null>(null)
  const draftingPickRef = useRef<DraftingPick | null>(null)
  const parallelTools = draftingParallelTools()
  const lastDiagnosticAtRef = useRef(0)
  rulerPoseRef.current = rulerPose
  setSquarePoseRef.current = setSquarePose
  compassPoseRef.current = compassPose
  draftingSettingsRef.current = draftingSettings
  activeDraftingKindRef.current = activeDraftingKind

  const updateDraftingSettings = useCallback((patch: Partial<DraftingSettings>) => {
    setDraftingSettings((current) => {
      const next = { ...current, ...patch }
      saveDraftingSettings(next)
      return next
    })
  }, [])

  // Construction colour and visibility are view settings: the paint and export code read them
  // from one place, and the committed ink repaints when they change. Strokes are never touched.
  useEffect(() => {
    setConstructionView({ visible: draftingSettings.showConstruction, color: draftingSettings.constructionColor })
  }, [draftingSettings.showConstruction, draftingSettings.constructionColor])
  useEffect(() => subscribeConstructionView(() => {
    committedCanvasDirtyRef.current = true
    // An export picture drawn before the change would still show the old layers.
    exportCacheRef.current = null
    redrawRef.current(true)
  }), [])

  // Construction layers of this note. Names, colours, locks, order and the active layer are saved with the page;
  // which layers this device shows is a per-device view state (lib/constructionLayers.ts).
  const [constructionLayers, setConstructionLayersState] = useState<ConstructionLayer[]>(() => [defaultConstructionLayer()])
  const [activeLayerId, setActiveLayerIdState] = useState(DEFAULT_CONSTRUCTION_LAYER_ID)
  const [layersPanelOpen, setLayersPanelOpen] = useState(false)
  const layersRef = useRef(constructionLayers)
  const activeLayerRef = useRef(activeLayerId)
  const layerNoteKeyRef = useRef('')
  useEffect(() => {
    setConstructionView({
      layers: constructionLayers.map((layer) => ({ id: layer.id, visible: layer.visible, color: layer.color })),
    })
  }, [constructionLayers])
  // The view is a module singleton: a board that goes away leaves no layers behind for the next note.
  useEffect(() => () => setConstructionView({ layers: [] }), [])
  const ensureLayerVisibleRef = useRef<() => void>(() => {})
  /** What a new construction stroke is tagged with: the construction flag, the active layer and that layer's colour. */
  const constructionStrokeFields = () => {
    const layer = layersRef.current.find((candidate) => candidate.id === activeLayerRef.current) ?? layersRef.current[0]
    ensureLayerVisibleRef.current()
    return {
      construction: true as const,
      layerId: layer?.id ?? DEFAULT_CONSTRUCTION_LAYER_ID,
      color: layer?.color ?? draftingSettingsRef.current.constructionColor,
    }
  }
  /** Konstruktionsmodus on and the active layer locked: a new construction stroke has no layer to go on. */
  const activeLayerLocked = () => Boolean(layersRef.current.find((layer) => layer.id === activeLayerRef.current)?.locked)
  const refuseLockedLayer = () => setNotice({ kind: 'info', text: 'Ebene ist gesperrt' })
  /** Eraser and lasso leave construction strokes of hidden or locked layers (and all of them while construction is hidden) alone. */
  const constructionProtects = () => layersProtectAnything(layersRef.current, draftingSettingsRef.current.showConstruction)
  const strokeIsLayerProtected = (stroke: InkStroke) => strokeIsProtected(stroke, layersRef.current, draftingSettingsRef.current.showConstruction)
  /** The layer list an undo step of ink was taken with, for the steps that change layers (deleting a layer with its strokes). */
  const layerStepsRef = useRef(new WeakMap<InkStroke[], { layers: ConstructionLayer[]; active: string }>())
  const stepMapsRef = useRef<Array<WeakMap<InkStroke[], unknown>>>([])
  stepMapsRef.current = [resizeStepsRef.current, foreignStepsRef.current, layerStepsRef.current, conversionStepsRef.current]
  /**
   * Undo and redo of a step that also changed the layers: the layers of that step come back (this device keeps what it
   * shows) and the step on the other stack gets the layers as they are now. Strokes whose layer is not in the list
   * (a step restored from a saved history) get an implicit layer, so no stroke ends up on a layer that does not exist.
   */
  const swapLayerStep = (from: InkStroke[], to: InkStroke[], strokes: InkStroke[]) => {
    const step = layerStepsRef.current.get(from)
    const before = layersRef.current
    if (step) layerStepsRef.current.set(to, { layers: before, active: activeLayerRef.current })
    const target = step
      ? step.layers.map((layer) => {
        const shown = before.find((candidate) => candidate.id === layer.id)
        return shown ? { ...layer, visible: shown.visible } : layer
      })
      : before
    const next = reconcileConstructionLayers(target, strokes)
    const active = step ? step.active : activeLayerRef.current
    if (JSON.stringify(next) === JSON.stringify(before) && active === activeLayerRef.current) return
    layersRef.current = next
    setConstructionLayersState(next)
    activeLayerRef.current = next.some((layer) => layer.id === active) ? active : next[0].id
    setActiveLayerIdState(activeLayerRef.current)
    writeLayerView(drawingIdRef.current || layerNoteKeyRef.current, layerVisibility(next))
  }

  /** One setter for all three tools; keeps the refs in step so pointer code sees the pose immediately. */
  const updateDraftingPick = useCallback((next: DraftingPick | null) => {
    draftingPickRef.current = next
    setDraftingPickState(next)
  }, [])

  /**
   * `keepMarks`: the change is not a move of the tool, so the picked A/B points
   * stay. Any other change of position, angle or size drops them.
   */
  const setDraftingPose = useCallback((kind: DraftingKind, pose: DraftingPose | null, keepMarks = false) => {
    if (pose && !keepMarks) {
      const current = kind === 'ruler' ? rulerPoseRef.current : kind === 'setSquare' ? setSquarePoseRef.current : null
      // Marks only come in with a placement (keepMarks); a stale copy of the pose, such as a drag's grab-time pose, never brings them back.
      if (current && (draftingGeometryChanged(current, pose) || (!current.throughA && !current.throughB))) pose = clearThroughPoints(pose)
    }
    if (!pose && draftingPickRef.current?.kind === kind) updateDraftingPick(null)
    if (kind === 'ruler') {
      rulerPoseRef.current = pose
      setRulerPose(pose)
    } else if (kind === 'setSquare') {
      setSquarePoseRef.current = pose
      setSetSquarePose(pose)
    } else {
      const next = pose ? asCompassPose(pose) : null
      compassPoseRef.current = next
      setCompassPose(next)
    }
    if (!pose && activeDraftingKindRef.current === kind) {
      activeDraftingKindRef.current = null
      setActiveDraftingKind(null)
    }
  }, [updateDraftingPick])

  const draftingPoseOf = useCallback((kind: DraftingKind): DraftingPose | null => (
    kind === 'ruler' ? rulerPoseRef.current : kind === 'setSquare' ? setSquarePoseRef.current : compassPoseRef.current
  ), [])

  useLayoutEffect(() => {
    if (!inline || !inputActive) {
      setInkToolbarHost(null)
      return
    }
    const sync = () => {
      const next = liveInkToolbarHost(
        resolveInkToolbarHost<HTMLElement>(document)
        ?? document.getElementById(INK_TOOLBAR_SLOT_ID),
      )
      setInkToolbarHost((current) => liveInkToolbarHost(current) === next ? current : next)
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [inline, inputActive])
  const heldInkRef = useRef<HeldInk<InkStroke>>(null as unknown as HeldInk<InkStroke>)
  heldInkRef.current ??= holdInk<InkStroke>(() => strokesRef.current)
  /** Where the strokes the lasso holds are in the list now (`current` can be read and set like the ref of a list). */
  const selectedStrokeIndexesRef = heldInkRef.current
  const inkDragRef = useRef<{
    kind: 'move' | 'scale' | 'rotate'
    /** The pointer that owns the drag; events from any other pointer are ignored. */
    pointerId: number
    startX: number
    startY: number
    origin: SelectionRect
    committed: boolean
    /** Resizing only: the dragged grip, the ink as the drag found it, and the resize still to be applied. */
    handle: InkSelectHandle
    base: InkStroke[]
    target: InkSelectResize | null
    /** The shift or resize the cached bitmap shows; committed once when the pointer lifts. */
    shift: { dx: number; dy: number }
    applied: InkSelectResize | null
    /** Turning only: the pivot (centre of the selected ink), the pointer's starting angle about it, and the turn to show. */
    pivotX: number
    pivotY: number
    startAngle: number
    turn: InkSelectRotation | null
    /** Turning only: the turn of the ink from the session's original (what is committed), the angle it means and its detent. */
    commitTurn: InkSelectRotation | null
    session: InkTurnSession | null
    angle: number
    pointerAngle: number
    rawAngle: number
    held: number | null
    detent: TurnDetent
    /** Resizing only: the ink's own box (the resize works on it; `origin` is the padded box around it) and the factors that keep stamps in their limits. */
    tight: SelectionRect
    factors: { min: number; max: number }
    /** The selection box element, moved directly while dragging (no React render per frame). */
    box: HTMLElement | null
    /** 'pending' until the first real movement; 'proxy' moves a cached bitmap; 'live' rebuilds the strokes per frame (light pages). */
    mode: 'pending' | 'proxy' | 'live'
    phase: 'painting' | 'hiding' | 'ready'
    waited: number
  } | null>(null)
  /** While a lasso drag moves a cached bitmap: the page without the selected strokes, which is all the repaint paints. */
  const dragHideRef = useRef<{ rest: InkStroke[] } | null>(null)
  const dragProxyRef = useRef<InkDragProxy | null>(null)
  const pageOverlayRef = useRef<HTMLDivElement | null>(null)
  /** The strokes the committed bitmap shows: the whole page, minus the selection while a drag moves it as a bitmap. */
  const paintStrokes = useCallback(() => dragHideRef.current?.rest ?? strokesRef.current, [])
  const selectionOriginRef = useRef<InkStroke[] | null>(null)
  const nudgeBurstRef = useRef(false)
  const nudgeBurstTimerRef = useRef(0)
  const turnSessionRef = useRef<InkTurnSession | null>(null)
  const lastTurnTapRef = useRef<{ t: number; x: number; y: number } | null>(null)
  const selectionMovedRef = useRef(false)
  const eraserAnchorRef = useRef<StrokePoint | null>(null)
  const [recognitionScope, setRecognitionScope] = useState<RecognitionScope>('page')
  const [resources, setResources] = useState<RecognitionResources | null>(null)
  // The trained letters could not be read: the text-to-handwriting dialog stops waiting for them.
  const [resourcesFailed, setResourcesFailed] = useState(false)
  const [trainingSampleCount, setTrainingSampleCount] = useState<number | null>(null)
  const [katexModule, setKatexModule] = useState<KatexModule | null>(null)
  const activeMode: RecognitionMode = mode === 'auto' ? recognizedMode : mode
  const activeArtBrush = ART_BRUSHES.find(({ id }) => id === artBrush) ?? ART_BRUSHES[0]
  const activeArtSymbol = artSymbolId ? artSymbolById.get(artSymbolId) ?? null : null
  const visibleArtSymbols = useMemo(() => artSymbolCategory === 'all'
    ? ART_SYMBOLS
    : ART_SYMBOLS.filter(({ category }) => category === artSymbolCategory), [artSymbolCategory])

  const inkCount = strokesRef.current.length
  const handwritingCount = handwritingStrokes(strokesRef.current).length
  const artCount = inkCount - handwritingCount
  const knownTrainingSampleCount = resources?.sampleCount ?? trainingSampleCount
  const averageConfidence = tokens.length
    ? Math.round(tokens.filter((token) => !token.isLayout).reduce((sum, token) => sum + token.confidence, 0) /
      Math.max(1, tokens.filter((token) => !token.isLayout).length))
    : 0

  const mathSolverInspection = useMemo(() => {
    if (!mathSolverInput.trim()) return { inspection: null, error: 'Kein Ausdruck ausgewählt.' }
    try {
      return { inspection: inspectMathInputSyntax(mathSolverInput), error: '' }
    } catch (error) {
      return {
        inspection: null,
        error: error instanceof Error ? error.message : 'Der Ausdruck ist nicht gültig.',
      }
    }
  }, [mathSolverInput])

  const needsMathRenderer = Boolean(
    (mathSolverSelection?.latex && mathSolverInput === mathSolverSelection.input)
    || (activeMode === 'math' && correction.trim()),
  )

  useEffect(() => {
    if (!needsMathRenderer || katexModule) return
    let active = true
    void loadKatexModule()
      .then((loaded) => {
        if (active) setKatexModule(loaded)
      })
      .catch(() => {
        // The editable LaTeX field remains usable if the optional preview
        // renderer cannot be loaded.
      })
    return () => { active = false }
  }, [katexModule, needsMathRenderer])

  const mathSolverPreview = useMemo(() => {
    const latex = mathSolverSelection && mathSolverInput === mathSolverSelection.input
      ? mathSolverSelection.latex
      : ''
    if (!latex || !katexModule) return ''
    try {
      return katexModule.default.renderToString(latex, {
        displayMode: true,
        throwOnError: false,
        strict: false,
        trust: false,
        maxExpand: 1000, maxSize: 50,
        output: 'htmlAndMathml',
      })
    } catch {
      return ''
    }
  }, [katexModule, mathSolverInput, mathSolverSelection])

  const mathCorrectionErrorRect = useMemo(() => {
    const session = mathCorrectionSession
    const lineIndex = session?.result?.errorLineIndex
    if (!session || lineIndex === undefined || !session.lines[lineIndex]) return null
    const current = session.lines[lineIndex]
    const previous = session.lines[lineIndex - 1]
    return previous && session.result?.lines[lineIndex]?.highlight !== 'line'
      ? changedMathTokenRect(previous.tokens, current.tokens, current.rect)
      : current.rect
  }, [mathCorrectionSession])

  useEffect(() => {
    setPenColor(settings.penColor)
    setPenWidth(settings.penWidth)
    if (!pagePaperStyle) setPaperStyle(settings.paperStyle)
    setMode(settings.recognitionMode)
    if (settings.recognitionMode === 'auto') {
      if (!tokens.length) setRecognizedMode(settings.lastRecognitionMode)
    } else {
      setRecognizedMode(settings.recognitionMode)
      setAutomaticResult(null)
    }
  }, [pagePaperStyle, settings.lastRecognitionMode, settings.paperStyle, settings.penColor, settings.penWidth, settings.recognitionMode, tokens.length])

  useEffect(() => {
    if (pagePaperStyle) setPaperStyle(pagePaperStyle)
  }, [pagePaperStyle])

  useEffect(() => {
    try {
      globalThis.localStorage?.setItem(ART_PREFERENCES_KEY, JSON.stringify({
        brush: artBrush,
        color: artColor,
        effect: artEffect,
        width: artWidth,
        widths: { ...artBrushWidthsRef.current, [artBrush]: artWidth },
        opacity: artOpacity,
        symbolSize: artSymbolSize,
        symbolRotation: artSymbolRotation,
        keepColor: markerKeepColor,
      }))
    } catch {
      // Die Zeichenwerkzeuge bleiben auch ohne verfügbaren Web-Speicher nutzbar.
    }
  }, [artBrush, artColor, artEffect, artOpacity, artSymbolRotation, artSymbolSize, artWidth, markerKeepColor])

  useEffect(() => {
    saveToolMemory({
      eraserSize,
      eraserMode,
      ...(tool === 'pen' || tool === 'eraser' ? { tool } : {}),
      inkMode,
      symbolId: artSymbolId,
      figureId,
      figureParams,
      figureSize,
      figureRotation,
      figureLineWidth,
      mathPlacement: mathSolverPlacement,
    })
  }, [artSymbolId, eraserMode, eraserSize, figureId, figureLineWidth, figureParams, figureRotation, figureSize, inkMode, mathSolverPlacement, tool])

  useEffect(() => {
    if (drawingId) drawingIdRef.current = drawingId
  }, [drawingId])

  // The page grew only on screen (ink beyond its stored edge, note just opened), and the boxes and links with it.
  const viewGrownRef = useRef(false)
  const openingFitRef = useRef(false)

  const setDirty = useCallback((dirty: boolean) => {
    if (exportingCanvasRef.current) return
    dirtyRef.current = dirty
    if (dirty && viewGrownRef.current) {
      // The first real change saves the grown page, so the boxes and links are saved as they stand on it too.
      viewGrownRef.current = false
      onNoteLinksExtentRef.current?.(noteLinksRef.current, undefined, { width: sourceWidthRef.current, height: sourceHeightRef.current })
      onTextFieldsExtentRef.current?.(textFieldsRef.current, undefined, { width: sourceWidthRef.current, height: sourceHeightRef.current })
    }
    if (!dirty) dirtySinceRef.current = null
    else dirtySinceRef.current ??= performance.now()
    setIsDirty(dirty)
    // The host guards note switches and the window close with this flag. A
    // page that has nothing to write (no strokes, no record: only its extent
    // followed the layout) must not keep those waiting on a save that never runs.
    // Neither may a page whose stored ink is still loading or failed to load.
    onDirtyChange?.(dirty && inkPagePersists(strokesRef.current.length, Boolean(drawingIdRef.current) || loadedDrawingIdRef.current !== undefined) && (!inkLoadBlocksSave() || drawnBeforePage())
      // A save that ends while strokes still wait for the page does not make them saved.
      || pendingInkPointerRef.current.length > 0)
  }, [drawnBeforePage, inkLoadBlocksSave, onDirtyChange])

  const bumpRevision = useCallback(() => {
    revisionRef.current += 1
    setRevision(revisionRef.current)
  }, [])

  const bumpInkRevision = useCallback((options: { redrawCommitted?: boolean; updateTranscript?: boolean; appendOnly?: boolean; fromFile?: boolean } = {}) => {
    inkRevisionRef.current += 1
    if (!options.fromFile) pageEditedRef.current = true
    contextualLearningRunRef.current += 1
    if (options.updateTranscript !== false && !options.appendOnly) transcriptNeedsFullRebuildRef.current = true
    if (options.redrawCommitted !== false) committedCanvasDirtyRef.current = true
    exportCacheRef.current = null
    if (options.updateTranscript !== false) {
      inkEditedRef.current = true
      setTranscriptRevision((current) => current + 1)
    }
    bumpRevision()
  }, [bumpRevision])

  // ── Live co-editing: strokes as a CRDT (lib/collab/liveInk.ts) ──────────
  const liveNoteRef = useRef(liveNote)
  liveNoteRef.current = liveNote
  const liveInkRef = useRef<LiveInk<InkStroke> | null>(null)
  const liveAttachedRef = useRef(false)
  const livePenTimerRef = useRef<number | null>(null)
  const liveSetDirtyRef = useRef(setDirty)
  liveSetDirtyRef.current = setDirty
  const liveBumpRef = useRef(bumpInkRevision)
  liveBumpRef.current = bumpInkRevision
  const [livePaper, setLivePaper] = useState<Element | null>(null)
  // The page the strokes are 0–1 of right now, its room for strokes of a page that reaches further, and the way from another PDF layout.
  const livePageFrameRef = useRef<() => PageFrame | null>(() => null)
  const fitLivePageRef = useRef<() => boolean>(() => false)
  /** A lasso drag or the eraser is under the pen: a page that grows from outside (a friend's stroke, typed text, the window) waits for its end. */
  const gestureHoldsPageRef = useRef<() => boolean>(() => false)
  /** Ends a lasso drag where it is on screen; the eraser goes on from its next point. */
  const letGoOfPageRef = useRef<() => void>(() => {})
  const moveLiveInkRef = useRef<(stroke: InkStroke, from: PageFrame) => boolean>(() => false)

  useEffect(() => {
    if (!liveNote) return undefined
    liveAttachedRef.current = false
    const revive = (value: Record<string, unknown>, framed: boolean) => {
      const raw = value as { baseWidth?: number; width?: number }
      return reviveSanitizedStroke(safeInkStrokes([{ ...value, baseWidth: raw.baseWidth ?? raw.width }], initialColorRef.current, { clampToSheet: !framed }))
    }
    const ink = liveNote.attachInk<InkStroke>((change) => {
      if (exportingCanvasRef.current || restoringCanvasRef.current) {
        afterExportRef.current.push(() => applyLiveChange(change))
        return
      }
      applyLiveChange(change)
    }, revive, {
      frame: () => livePageFrameRef.current(),
      move: (stroke, from) => moveLiveInkRef.current(stroke, from),
    })
    function applyLiveChange(change: InkRemoteChange<InkStroke>) {
      // The other person's strokes: added, erased, moved. They also go into the undo and redo
      // snapshots, so Ctrl+Z only ever takes back this person's own work.
      const live = liveInkRef.current
      const froms = change.replaced.map((entry) => entry.from)
      const patch = (list: InkStroke[]): InkStroke[] => {
        if (!change.removed.length && !change.replaced.length) return list
        // The board may hold equal copies of the strokes the other person changed, so they are found by id or content.
        const gone = live ? live.locate(list, change.removed) : new Set<InkStroke>(change.removed)
        const moved = live ? live.locate(list, froms) : new Set<InkStroke>(froms)
        return list.filter((stroke) => !gone.has(stroke)).map((stroke) => {
          if (!moved.has(stroke)) return stroke
          const entry = change.replaced.find((candidate) => candidate.from === stroke || (live && live.idOf(candidate.from) !== undefined && live.idOf(candidate.from) === live.idOf(stroke)))
          return entry ? entry.to : stroke
        })
      }
      const drag = inkDragRef.current
      // In a drag the selected strokes are new objects every frame; the erased one is known by the stroke it was at the start.
      const erased = drag && live ? live.locate(drag.base, change.removed) : null
      const before = erased?.size ? strokesRef.current.filter((_, index) => !erased.has(drag!.base[index])) : strokesRef.current
      if (erased?.size) drag!.base = drag!.base.filter((stroke) => !erased.has(stroke))
      const next = [...patch(before), ...change.added]
      // A stroke the other person moved is a new object in the same place of the list, a lasso here keeps holding it.
      if (change.replaced.length) heldInkRef.current.follow(before, before.map((stroke) => patch([stroke])[0] ?? stroke))
      if (drag) {
        drag.base = [...before.flatMap((stroke, index) => (patch([stroke]).length ? [drag.base[index] ?? stroke] : [])), ...change.added]
        if (drag.session) drag.session = { ...drag.session, base: drag.base }
      }
      // The page before the gesture under the pen, and before a dot that may become a calculation: undo, a scribble that erases
      // and a cancelled gesture go back to it, and took the other person's new strokes away again, for everybody.
      beforeGestureRef.current = [...patch(beforeGestureRef.current), ...change.added]
      if (pendingSolverTapRef.current) pendingSolverTapRef.current.snapshot = [...patch(pendingSolverTapRef.current.snapshot), ...change.added]
      undoRef.current = undoRef.current.map((snapshot) => carryStepEntries(snapshot, [...patch(snapshot), ...change.added], stepMapsRef.current))
      redoRef.current = redoRef.current.map((snapshot) => carryStepEntries(snapshot, [...patch(snapshot), ...change.added], stepMapsRef.current))
      strokesRef.current = next
      liveInkRef.current?.acknowledge(next)
      fitLive([...change.added, ...change.replaced.map((entry) => entry.to)])
      liveBumpRef.current()
      liveSetDirtyRef.current(true)
    }
    // The other person's page reaches further than this one (it grew there): this one grows as well, once no stroke is being drawn.
    let fitTimer = 0
    function fitLive(arrived: readonly InkStroke[]) {
      if (!arrived.some(offPage)) return
      window.clearTimeout(fitTimer)
      const fit = () => {
        if (activeStrokeRef.current || gestureHoldsPageRef.current() || exportingCanvasRef.current || restoringCanvasRef.current) { fitTimer = window.setTimeout(fit, 250); return }
        if (fitLivePageRef.current()) liveBumpRef.current()
      }
      fit()
    }
    liveInkRef.current = ink
    const attach = () => {
      // A board can start with its stored page and the live note at once: joined before that page is read, all its ink was there twice.
      if (liveAttachedRef.current || !inkReadyRef.current || inkLoadBlocksSave()) return
      liveAttachedRef.current = true
      const merged = ink.attach(strokesRef.current)
      const same = merged.length === strokesRef.current.length && merged.every((stroke, index) => stroke === strokesRef.current[index])
      if (!same) {
        strokesRef.current = merged
        ink.acknowledge(merged)
        fitLive(merged)
        liveBumpRef.current()
        liveSetDirtyRef.current(true)
      } else {
        ink.acknowledge(strokesRef.current)
      }
    }
    attach()
    // The stored page may still be loading; keep trying until the board has its strokes.
    const timer = window.setInterval(() => { attach(); if (liveAttachedRef.current) window.clearInterval(timer) }, 250)
    return () => {
      window.clearInterval(timer)
      window.clearTimeout(fitTimer)
      ink.destroy()
      if (liveInkRef.current === ink) liveInkRef.current = null
      liveAttachedRef.current = false
    }
  }, [liveNote])

  // A live link share (share-live.mjs keeps the ink): the page the strokes are 0-1 of, and for a PDF note where its
  // pages sit on it, so the share record and the browser draw the strokes where they are here. Only after the
  // board's own strokes are in the document: the server then adopts record-only strokes without doubling these.
  useEffect(() => {
    const note = liveNote
    if (!note?.inkLive || !note.canWrite) return undefined
    let timer = 0
    let tries = 0
    const round = (value: number) => Math.round(value * 1e6) / 1e6
    const publish = () => {
      timer = 0
      if (!liveAttachedRef.current) {
        if ((tries += 1) < 40) timer = window.setTimeout(publish, 250)
        return
      }
      void (async () => {
        let pages: string | undefined
        const paper = surfaceRef.current?.closest('.unified-paper') as HTMLElement | null
        if (paper?.querySelector('[data-pdf-page]')) {
          const { capturePdfPageBoxes } = await import('../lib/noteExport/sheetCapture')
          const rect = paper.getBoundingClientRect()
          const zoom = paper.offsetWidth > 0 ? rect.width / paper.offsetWidth : 1
          const width = rect.width / (zoom || 1)
          const height = rect.height / (zoom || 1)
          if (width > 0 && height > 0) {
            pages = JSON.stringify(capturePdfPageBoxes(paper).map((box) => ({
              page: box.page,
              ...(box.side ? { side: true } : {}),
              left: round(box.left / width),
              top: round(box.top / height),
              width: round(box.width / width),
              height: round(box.height / height),
              ...(box.rotation ? { rotation: box.rotation } : {}),
            })))
          }
        }
        if (liveNoteRef.current === note) note.setPage({ w: sourceWidthRef.current, h: sourceHeightRef.current, pages })
      })().catch(() => undefined)
    }
    timer = window.setTimeout(publish, 400)
    return () => { if (timer) window.clearTimeout(timer) }
  }, [liveNote, revision])

  // This person's committed strokes go out as adds, erases and moves (one cheap diff per change).
  useEffect(() => {
    // A lasso drag under way is not sent half done (a friend's stroke arriving in it brings a new revision too): its end sends it.
    if (inkDragRef.current?.committed) return
    if (liveAttachedRef.current && liveInkRef.current && liveNoteRef.current?.canWrite) liveInkRef.current.push(strokesRef.current)
  }, [revision])

  const reportLivePen = useCallback((point: { x: number; y: number } | null) => {
    const note = liveNoteRef.current
    if (!note?.canWrite) return
    if (livePenTimerRef.current !== null) window.clearTimeout(livePenTimerRef.current)
    livePenTimerRef.current = null
    if (!point) { note.setPen(null); return }
    note.setPen({ x: point.x, y: point.y, down: true })
    // The indicator fades two seconds after the pen stops.
    livePenTimerRef.current = window.setTimeout(() => { livePenTimerRef.current = null; note.setPen(null) }, 2000)
  }, [])
  const livePeople = useSyncExternalStore(
    (listener) => (liveNote ? liveNote.onPeople(listener) : () => undefined),
    () => (liveNote ? liveNote.people() : EMPTY_LIVE_PEOPLE),
  )
  useEffect(() => {
    if (!liveNote || !inline) { setLivePaper(null); return }
    setLivePaper(surfaceRef.current?.closest('.unified-paper') ?? null)
  }, [inline, liveNote, revision])

  const updateHistoryState = useCallback(() => {
    // Undo, redo, and clear stay on the keyboard. The bar no longer shows them.
  }, [])

  // Ends a running conversion at once: the run counter changes, so the gates stop the work and nothing it still produces is
  // shown. The ink of the page is never touched by a conversion.
  const endRecognition = useCallback(() => {
    recognitionRunRef.current += 1
    setIsRecognizing(false)
    setRecognitionProgress(null)
  }, [])

  /** Closes the card. A conversion that is still running ends with it: its result would open the card again. */
  const closeConversion = useCallback(() => {
    endRecognition()
    setConversionOpen(false)
  }, [endRecognition])

  const clearRecognitionScope = useCallback(() => {
    selectionStartRef.current = null
    selectionLoopRef.current = null
    setSelectionLoop([])
    recognitionStrokesRef.current = null
    setSelectionMode(false)
    setSelectionRect(null)
    setRecognitionScope('page')
  }, [])

  /**
   * Paint the active stroke onto the live layer incrementally.
   *
   * Every segment whose smoothing neighbour is known is painted exactly once,
   * in its final shape. The newest segment (its neighbour is still unknown)
   * and the predicted continuation form a volatile tail: their box is
   * remembered, cleared before the next paint (clipped, so nothing outside
   * is touched) and the permanent segments underneath are repainted. This
   * replaces clearing the whole slice bitmap and re-stroking the whole stroke
   * on every frame — which grew with the length of the word being written.
   *
   * `activeRenderedPointCountRef` = 0 means the bitmap must be replaced
   * (new stroke, or a remeasure/slice move made the old pixels stale).
   */
  const paintLiveInk = useCallback((
    context: CanvasRenderingContext2D,
    stroke: InkStroke,
    previewPoints: ReadonlyArray<Pick<StrokePoint, 'x' | 'y' | 'pressure'>>,
  ) => {
    const { width: pixelWidth, height: pixelHeight, virtualHeight, layoutWidth, topPx } = canvasPixelSizeRef.current
    if (!pixelWidth || !pixelHeight || !virtualHeight) return false
    if (!stroke.points.length) return true
    // The live bitmap is a slice of the sheet's paint space (pixelWidth ×
    // virtualHeight): its own when it is smaller than the committed slice,
    // else the committed one.
    const slice = liveSliceRef.current
    const paintLeft = slice?.leftPx ?? 0
    const paintTop = slice?.topPx ?? topPx
    const liveWidth = slice?.width ?? pixelWidth
    const liveHeight = slice?.height ?? pixelHeight
    const smoothing = settings.smoothing
    const sourceWidthNow = sourceWidthRef.current
    const margin = inkStrokePaintMargin(
      { ...stroke, symbolPaths: placedSymbolPaths(stroke) },
      inkStrokePaintScale(pixelWidth, layoutWidth > 1 ? layoutWidth : sourceWidthNow),
    )
    const toDevice = (rect: LiveInkRect): LiveInkRect => ({
      x0: rect.x0 - paintLeft,
      y0: rect.y0 - paintTop,
      x1: rect.x1 - paintLeft,
      y1: rect.y1 - paintTop,
    })
    const remember = (rect: LiveInkRect | null) => {
      if (rect) liveInkBoundsRef.current = unionLiveInkRect(liveInkBoundsRef.current, toDevice(rect))
    }
    const rendered = activeRenderedPointCountRef.current
    if (
      rendered !== 0
      && liveTailRef.current.count === stroke.points.length
      && !liveTailRef.current.predicted
      && !previewPoints.length
    ) return true
    liveTailRef.current = { count: stroke.points.length, predicted: previewPoints.length > 0 }
    context.imageSmoothingEnabled = false
    const coverage = markerCoverageRef.current
    const liveInkOptions = coverage ? {
      coverage,
      stamp: false,
      coverageOrigin: { x: paintLeft, y: paintTop - topPx },
    } : undefined
    if (!stroke.symbolId && !stroke.figureId && inkStrokeIsTranslucent(stroke)) {
      const paintStroke = { ...stroke, symbolPaths: placedSymbolPaths(stroke) }
      if (liveTranslucentCanGrow(paintStroke)) {
        // Append the new segments onto one opaque coverage and tint that box
        // once. Restroke-the-whole-stroke made a long marker hitch, and a
        // per-segment alpha composite left a dark band at every joint.
        const grown = paintGrowingTranslucentStroke({
          session: rendered === 0 ? null : liveTranslucentRef.current,
          target: { context, width: liveWidth, height: liveHeight },
          stroke: paintStroke,
          pageWidth: pixelWidth,
          pageHeight: virtualHeight,
          smoothing,
          sourceWidth: sourceWidthNow,
          layoutWidth,
          originX: -paintLeft,
          originY: -paintTop,
          replace: rendered === 0 || liveTranslucentRef.current === null,
          settle: false,
          previewPoints,
          options: liveInkOptions,
        })
        liveTranslucentRef.current = grown.session
        liveVolatileRectRef.current = null
        const shown = previewPoints.length
          ? [...stroke.points, ...previewPoints]
          : stroke.points
        remember(liveInkSegmentBox(shown, 0, shown.length - 1, pixelWidth, virtualHeight, margin))
        activeRenderedPointCountRef.current = Math.max(1, stroke.points.length)
        liveCanvasHasInkRef.current = true
        return true
      }
      // Spray and calligraphy have no single coverage pass. Repaint those whole.
      liveTranslucentRef.current = null
      context.setTransform(1, 0, 0, 1, 0, 0)
      if (liveCanvasHasInkRef.current) {
        const bounds = rendered === 0 ? null : liveInkBoundsRef.current
        if (bounds) context.clearRect(bounds.x0, bounds.y0, bounds.x1 - bounds.x0, bounds.y1 - bounds.y0)
        else context.clearRect(0, 0, liveWidth, liveHeight)
      }
      liveInkBoundsRef.current = null
      liveVolatileRectRef.current = null
      const whole: InkStroke = previewPoints.length
        ? { ...stroke, points: [...stroke.points, ...previewPoints as StrokePoint[]] }
        : stroke
      context.setTransform(1, 0, 0, 1, -paintLeft, -paintTop)
      drawInkStroke(context, whole, pixelWidth, virtualHeight, smoothing, 1, sourceWidthNow, layoutWidth, whole.points.length, liveInkOptions)
      remember(liveInkSegmentBox(whole.points, 0, whole.points.length - 1, pixelWidth, virtualHeight, margin))
      activeRenderedPointCountRef.current = Math.max(1, stroke.points.length)
      liveCanvasHasInkRef.current = true
      return true
    }
    // replaceLive: predicted points and remeasures never overdraw a stale
    // bitmap — what they painted last frame is cleared before painting again.
    const replaceLive = rendered === 0
    if (replaceLive) {
      if (liveCanvasHasInkRef.current) {
        context.setTransform(1, 0, 0, 1, 0, 0)
        context.clearRect(0, 0, liveWidth, liveHeight)
      }
      liveInkBoundsRef.current = null
      liveVolatileRectRef.current = null
    } else if (liveVolatileRectRef.current) {
      const volatile = liveVolatileRectRef.current
      liveVolatileRectRef.current = null
      context.save()
      context.setTransform(1, 0, 0, 1, -paintLeft, -paintTop)
      context.beginPath()
      context.rect(volatile.x0, volatile.y0, volatile.x1 - volatile.x0, volatile.y1 - volatile.y0)
      context.clip()
      context.clearRect(volatile.x0, volatile.y0, volatile.x1 - volatile.x0, volatile.y1 - volatile.y0)
      // Restore the permanent segments the tail was painted over. Segment i
      // joins points i-1 and i; runs of touching segments paint in one call.
      let runStart = -1
      for (let segment = 1; segment <= rendered; segment += 1) {
        const touches = segment < rendered
          && liveInkRectsTouch(volatile, liveInkSegmentBox(stroke.points, segment - 1, segment, pixelWidth, virtualHeight, margin)!)
        if (touches && runStart < 0) runStart = segment
        if (!touches && runStart >= 0) {
          drawInkStroke(context, stroke, pixelWidth, virtualHeight, smoothing, runStart, sourceWidthNow, layoutWidth, segment, liveInkOptions)
          runStart = -1
        }
      }
      context.restore()
    }
    context.setTransform(1, 0, 0, 1, -paintLeft, -paintTop)
    const count = stroke.points.length
    // Segments below permanentEnd have their smoothing neighbour and are final.
    const permanentEnd = Math.max(1, count - 1)
    const startSegment = Math.max(1, activeRenderedPointCountRef.current)
    if (permanentEnd > startSegment) {
      drawInkStroke(context, stroke, pixelWidth, virtualHeight, smoothing, startSegment, sourceWidthNow, layoutWidth, permanentEnd, liveInkOptions)
      remember(liveInkSegmentBox(stroke.points, startSegment - 1, permanentEnd - 1, pixelWidth, virtualHeight, margin))
    }
    activeRenderedPointCountRef.current = permanentEnd
    // Volatile tail: the newest committed segment (or the single dot). A
    // prediction is a separate extension from the last sample, so it cannot
    // bend ink that already happened off in another direction.
    const tailStart = Math.max(1, count - 1)
    if (count === 1) {
      drawInkStroke(context, stroke, pixelWidth, virtualHeight, smoothing, 1, sourceWidthNow, layoutWidth, stroke.points.length, liveInkOptions)
      liveVolatileRectRef.current = liveInkSegmentBox(stroke.points, 0, 0, pixelWidth, virtualHeight, margin)
    } else {
      drawInkStroke(context, stroke, pixelWidth, virtualHeight, smoothing, tailStart, sourceWidthNow, layoutWidth, stroke.points.length, liveInkOptions)
      liveVolatileRectRef.current = liveInkSegmentBox(stroke.points, tailStart - 1, count - 1, pixelWidth, virtualHeight, margin)
    }
    if (previewPoints.length) {
      const extensionPoints = [stroke.points[count - 1], ...previewPoints]
      const extension: InkStroke = { ...stroke, points: extensionPoints as StrokePoint[] }
      drawInkStroke(context, extension, pixelWidth, virtualHeight, smoothing, 1, sourceWidthNow, layoutWidth, extension.points.length, liveInkOptions)
      liveVolatileRectRef.current = unionLiveInkRect(
        liveVolatileRectRef.current,
        liveInkSegmentBox(extensionPoints, 0, extensionPoints.length - 1, pixelWidth, virtualHeight, margin),
      )
    }
    remember(liveVolatileRectRef.current)
    liveCanvasHasInkRef.current = true
    return true
  }, [settings.smoothing])

  const wipeLiveInk = useCallback(() => {
    wipeLiveInkCanvas(canvasRef.current, liveInkBoundsRef.current)
    liveInkBoundsRef.current = null
    liveVolatileRectRef.current = null
    liveCanvasHasInkRef.current = false
    liveTranslucentRef.current = null
  }, [])

  /**
   * Drops the running heavy repaint. A cancelled job never swaps its page in,
   * its mask is kept for the next job, and the offscreen page is freed after an
   * idle spell unless a new job takes it first.
   */
  const cancelInkPaint = useCallback(() => {
    const job = inkPaintJobRef.current
    if (!job) return
    if (job.frame) cancelAnimationFrame(job.frame)
    inkPaintJobRef.current = null
    if (job.coverage) spareInkCoverageRef.current = job.coverage
    inkBufferRef.current?.settle()
  }, [])

  /** Brings the Rust page up to date. Strokes that did not change keep their tiles. */
  const syncViewportScene = useCallback((layoutWidth: number, layoutHeight: number) => {
    const raster = viewportRasterRef.current
    if (!raster) return
    const scene = viewportSceneRef.current
    const stale = scene.width !== layoutWidth || scene.height !== layoutHeight || scene.smoothing !== settings.smoothing
    if (!committedCanvasDirtyRef.current && !stale) return
    raster.setScene(layoutWidth, layoutHeight, settings.smoothing, paintStrokes())
    viewportSceneRef.current = { width: layoutWidth, height: layoutHeight, smoothing: settings.smoothing }
    committedCanvasDirtyRef.current = false
  }, [settings.smoothing])

  /**
   * Committed layer of the viewport raster. A box move at the same scale
   * shifts the bitmap and paints only the uncovered strips; a page change
   * paints only the region its strokes touched; anything else repaints the box.
   */
  const paintViewportCommitted = useCallback((placement: ViewportRasterPlacement) => {
    const raster = viewportRasterRef.current
    const canvas = committedCanvasRef.current
    const context = canvas?.getContext('2d')
    if (!raster || !canvas || !context) return
    const view = viewportRasterViewOf(placement)
    const shift = viewportRasterShift(viewportPaintedRef.current, view)
    const regions: ViewportRasterRegion[] = []
    if (shift) {
      shiftCanvasBitmap(canvas, shift.dx, shift.dy)
      regions.push(...shift.regions)
      const dirty = raster.dirtyRegion(view)
      if (dirty) regions.push(dirty)
    } else {
      regions.push({ x: 0, y: 0, width: view.width, height: view.height })
    }
    for (const region of regions) {
      if (region.width <= 0 || region.height <= 0) continue
      const image = raster.paint(view, region)
      if (!image.width || !image.height) continue
      context.putImageData(new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height), region.x, region.y)
    }
    raster.clearDirty()
    viewportPaintedRef.current = view
  }, [])

  /**
   * Viewport raster (flag on): both canvases cover one box — the visible
   * sheet plus the live guard — at the camera's device scale, so the bitmap
   * stays one px per screen px at any zoom and is never page-sized.
   */
  const redrawViewportRaster = useCallback((layoutWidth: number, layoutHeight: number, measureLayout: boolean) => {
    const canvas = canvasRef.current
    const committedCanvas = committedCanvasRef.current
    if (!canvas || !committedCanvas || !viewportRasterRef.current) return
    // The raster owns this bitmap now (it is resized to the viewport below). A
    // heavy slice job still running would swap a page-sized page over the tiles
    // and wipe the live stroke, so it ends here.
    cancelInkPaint()
    const next = placeViewportRaster(
      liveWindowLayoutRef.current,
      { width: layoutWidth, height: layoutHeight },
      viewZoomRef.current,
      window.devicePixelRatio || 1,
    )
    const current = viewportPlacementRef.current
    const moved = !current
      || current.key !== next.key
      || current.paint.width !== next.paint.width
      || current.paint.height !== next.paint.height
    // As on the slice path: a grow or a box move under the pen applies now,
    // a pure zoom waits for the pen to lift.
    const placement = moved && current && activeStrokeRef.current && !measureLayout ? current : next
    if (placement !== current) {
      viewportPlacementRef.current = placement
      canvasPixelSizeRef.current = {
        width: placement.paint.width,
        height: placement.slice.height,
        virtualHeight: placement.paint.height,
        layoutWidth,
        layoutHeight,
        topPx: placement.slice.topPx,
      }
      liveSliceRef.current = { ...placement.slice }
      inkWindowRef.current = FULL_INK_WINDOW
      applyInkBoxToCanvases([committedCanvas, canvas], liveInkSliceLayoutStyle(placement.box))
      if (activeStrokeRef.current) {
        activeRenderedPointCountRef.current = 0
        liveCanvasHasInkRef.current = true
      }
    }
    const { width, height } = placement.slice
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
      activeRenderedPointCountRef.current = 0
      liveCanvasHasInkRef.current = false
      const fresh = canvas.getContext('2d', { alpha: true })
      if (fresh) {
        fresh.setTransform(1, 0, 0, 1, 0, 0)
        fresh.clearRect(0, 0, 1, 1)
      }
    }
    if (committedCanvas.width !== width || committedCanvas.height !== height) {
      committedCanvas.width = width
      committedCanvas.height = height
      viewportPaintedRef.current = null
    }
    syncViewportScene(layoutWidth, layoutHeight)
    paintViewportCommitted(placement)

    const context = canvas.getContext('2d', { alpha: true })
    if (!context) return
    context.imageSmoothingEnabled = !activeStrokeRef.current
    context.imageSmoothingQuality = activeStrokeRef.current ? 'low' : 'high'
    const activeStroke = activeStrokeRef.current
    if (!activeStroke) {
      // The tiles above already show every stroke, and no slice job is left to
      // swap later (it was cancelled on entry): the live copy can go now.
      if (liveCanvasHasInkRef.current) {
        context.setTransform(1, 0, 0, 1, 0, 0)
        context.clearRect(0, 0, canvas.width, canvas.height)
      }
      activeRenderedPointCountRef.current = 0
      liveCanvasHasInkRef.current = false
      liveInkBoundsRef.current = null
      liveVolatileRectRef.current = null
      return
    }
    paintLiveInk(context, activeStroke, [])
  }, [cancelInkPaint, paintLiveInk, paintViewportCommitted, syncViewportScene])

  const redraw = useCallback((measureLayout = false) => {
    const growRemap = growRemapRef.current
    growRemapRef.current = null
    const canvas = canvasRef.current
    const committedCanvas = committedCanvasRef.current
    const surface = surfaceRef.current
    if (!canvas || !committedCanvas || !surface) return
    const shell = surface.parentElement
    // Standalone tablet board: fit an A4 box in the shell. Inline overlay
    // must fill the paper — A4-aspect sizing on a tall PDF collapses to a
    // strip (hairline / no hit on the note).
    if (inline) {
      const paper = surface.closest('.unified-paper') as HTMLElement | null
      const plane = (surface.closest('.paper-sheet-plane') ?? paper?.closest('.paper-sheet-plane')) as HTMLElement | null
      markdownNoteInkOverlaySize(
        { width: boardRef.current?.offsetWidth ?? 0, height: boardRef.current?.offsetHeight ?? 0 },
        { width: paper?.offsetWidth ?? 0, height: paper?.offsetHeight ?? 0 },
        { width: plane?.offsetWidth ?? 0, height: plane?.offsetHeight ?? 0 },
      )
      if (
        paper
        && (surface.offsetWidth < 8 || surface.offsetHeight < 8)
        && paper.offsetWidth > 8
        && paper.offsetHeight > 8
      ) {
        surface.style.width = `${paper.offsetWidth}px`
        surface.style.height = `${paper.offsetHeight}px`
      }
    } else if ((measureLayout || !canvasPixelSizeRef.current.width) && shell) {
      const availableWidth = Math.max(240, shell.clientWidth - 20)
      const availableHeight = Math.max(150, shell.clientHeight - 48)
      const sourceRatio = sourceWidth / sourceHeight
      const width = Math.min(availableWidth, availableHeight * sourceRatio)
      const height = width / sourceRatio
      const cssWidth = `${Math.round(width)}px`
      const cssHeight = `${Math.round(height)}px`
      if (surface.style.width !== cssWidth) surface.style.width = cssWidth
      if (surface.style.height !== cssHeight) surface.style.height = cssHeight
    }
    // Use layout size (offset*), not getBoundingClientRect: CSS zoom/rotation of the
    // sheet must not change coordinate space mid-stroke. Quality is increased by a
    // denser backing store that tracks view zoom instead.
    const paper = inline ? (surface.closest('.unified-paper') as HTMLElement | null) : null
    const layoutWidth = paper?.offsetWidth || surface.offsetWidth || surface.clientWidth
    const layoutHeight = paper?.offsetHeight || surface.offsetHeight || surface.clientHeight
    if (layoutWidth <= 0 || layoutHeight <= 0) return
    // Paint only 0–1 of this sheet. The resize observer rescales the strokes
    // after a debounce; a redraw before it (a scroll re-slice, a state change,
    // the effect that added a text line) painted 0–1 of the previous sheet on
    // the grown one, and the ink slid down until the observer put it back.
    if (paper && !activeStrokeRef.current) {
      catchUpPaintedLayoutRef.current()
      // PDF pages re-centred or resized under the ink: it follows them, in this same paint.
      reanchorPdfInkRef.current()
    }
    if (inline && viewportRasterRef.current) {
      committedPatchRef.current = null
      redrawViewportRaster(layoutWidth, layoutHeight, measureLayout)
      return
    }
    // The slice is planned in layout px (inkWindowLayoutRef); here it becomes
    // the CSS box, the bitmap size and the paint translate — all in one
    // synchronous pass, so no frame can show the bitmap at a stale box.
    const layoutWindow = inline ? inkWindowLayoutRef.current : null
    const liveLayout = inline ? liveWindowLayoutRef.current : null
    const windowLayoutHeight = Math.max(1, layoutWindow ? Math.min(layoutHeight, layoutWindow.height) : layoutHeight)
    // The zoom the bitmap is made for: the preview's while a pinch rests, else the camera's.
    const rasterZoom = previewRasterZoomRef.current ?? keptRasterZoomRef.current ?? viewZoomRef.current
    const qualityKey = [
      Math.round(layoutWidth),
      Math.round(layoutHeight),
      Math.round(windowLayoutHeight),
      layoutWindow ? Math.round(layoutWindow.top) : 'full',
      liveLayout ? [liveLayout.left, liveLayout.top, liveLayout.width, liveLayout.height].map(Math.round).join(',') : 'shared',
      rasterZoom.toFixed(2),
      (window.devicePixelRatio || 1).toFixed(2),
      inline ? 'i' : 'f',
    ].join(':')
    const shouldRemeasure = measureLayout
      || !canvasPixelSizeRef.current.width
      || canvasQualityKeyRef.current !== qualityKey
    // Box, bitmap size and paint offset of both canvases from the planned
    // slices. The live layer gets its own (smaller) slice when one is planned.
    const placeCanvases = () => {
      const nextSize = computeInkPixelSize(layoutWidth, windowLayoutHeight, rasterZoom, inline)
      const placed = placeInkWindow(layoutWindow, layoutHeight, nextSize.height)
      const moved = placed.topPx !== canvasPixelSizeRef.current.topPx
      inkWindowRef.current = placed.window
      canvasPixelSizeRef.current = {
        width: nextSize.width,
        height: nextSize.height,
        virtualHeight: placed.virtualHeight,
        layoutWidth,
        layoutHeight,
        topPx: placed.topPx,
      }
      canvasQualityKeyRef.current = qualityKey
      const paperBox = inline ? { width: layoutWidth, height: layoutHeight } : null
      // The committed canvas keeps the box of the bitmap it shows. The new box
      // is applied by whatever paints that bitmap (`showCommittedPlan`), in
      // the same task: a heavy page is painted across frames, and the old
      // bitmap stretched into the new slice's box for those frames was the
      // ink that sat in the wrong place after every zoom.
      const full = isFullInkWindow(placed.window)
      committedPlanRef.current = {
        window: placed.window,
        paper: paperBox,
        top: full ? 0 : placed.top,
        bottom: full ? layoutHeight : placed.top + windowLayoutHeight,
      }
      const live = liveLayout
        ? placeLiveInkWindow(liveLayout, { width: layoutWidth, height: layoutHeight }, { width: nextSize.width, height: placed.virtualHeight })
        : null
      const liveMoved = !sameLiveInkSlice(liveSliceRef.current, live?.slice ?? null)
      liveSliceRef.current = live?.slice ?? null
      applyLiveInkBoxToCanvas(canvas, live?.box ?? null, placed.window, paperBox)
      return moved || liveMoved
    }
    // Page growth and slice moves force measureLayout=true and apply even
    // mid-stroke (the live stroke is repainted whole); pure zoom waits for
    // the pen to lift.
    if (shouldRemeasure && (measureLayout || !activeStrokeRef.current)) {
      const moved = placeCanvases()
      if (activeStrokeRef.current && (moved || liveCanvasHasInkRef.current)) {
        // Force a full live-canvas replace so a remesure cannot overdraw the
        // previous bitmap (that leftover is the "ghost copy" of the writing).
        activeRenderedPointCountRef.current = 0
        liveCanvasHasInkRef.current = true
      }
    } else if (!canvasPixelSizeRef.current.width) {
      placeCanvases()
    }
    const inkWindow = inkWindowRef.current
    const { width: pixelWidth, height: pixelHeight, virtualHeight, layoutWidth: paintLayoutWidth, topPx } = canvasPixelSizeRef.current
    if (!pixelWidth || !pixelHeight || !virtualHeight) return
    const committedPlan = committedPlanRef.current
    const shownDrawing = drawingIdRef.current || loadedDrawingIdRef.current || null
    /** Move the committed canvas to the box of the bitmap that is put on it in this same task. */
    const showCommittedPlan = (plan: CommittedInkPlan | null = committedPlan) => {
      if (!plan) return
      applyInkWindowToCanvases([committedCanvas], plan.window, plan.paper)
      committedShownRef.current = { top: plan.top, bottom: plan.bottom, drawing: shownDrawing }
    }
    const liveWidth = liveSliceRef.current?.width ?? pixelWidth
    const liveHeight = liveSliceRef.current?.height ?? pixelHeight
    const liveCanvasResized = canvas.width !== liveWidth || canvas.height !== liveHeight
    if (canvas.width !== liveWidth) canvas.width = liveWidth
    if (canvas.height !== liveHeight) canvas.height = liveHeight
    if (liveCanvasResized) {
      activeRenderedPointCountRef.current = 0
      liveCanvasHasInkRef.current = false
      // Chromium backs a fresh canvas lazily on its first draw call; a
      // viewport-sized live bitmap costs several ms. Pay that here, in the
      // layout pass, so the first pen-down sample paints immediately.
      const fresh = canvas.getContext('2d', { alpha: true })
      if (fresh) {
        fresh.setTransform(1, 0, 0, 1, 0, 0)
        fresh.clearRect(0, 0, 1, 1)
      }
    }
    // A canvas resize clears its bitmap, so the visible canvas is only resized in
    // the task that paints it: `paintInPlace` for a synchronous repaint, the swap
    // for a heavy page. Until then the old picture stays on screen and the CSS
    // box stretches it, instead of a blank page for the whole job.
    const committedResized = committedCanvas.width !== pixelWidth || committedCanvas.height !== pixelHeight
    // What the visible bitmap shows before a resize drops its seal (a grow under the pen copies it).
    const heldBeforeResize = committedBitmapRef.current
    if (committedResized) committedBitmapRef.current = null

    // Content the committed bitmap depends on. The slice top is not part of
    // it: a move at the same size copies the bitmap and paints only the new
    // rows. Nor is the sheet height: a bottom grow rescales 0–1 ink by the
    // same factor as the paint height, so every row stays where it is — as
    // long as the rows per layout px hold, which the pixel budget can change
    // on a tall sheet. Gradient inks anchor to the paint height, so they do
    // force a repaint.
    const gradientInk = paintStrokes().some((stroke) => stroke.colorEffect && stroke.colorEffect !== 'solid')
    const contentKey = [
      pixelWidth,
      pixelHeight,
      (pixelHeight / windowLayoutHeight).toFixed(5),
      paperStyle,
      clampPaperSquareMm(settings.paperSquareMm),
      settings.smoothing,
      paintLayoutWidth || layoutWidth,
      inline,
      gradientInk ? Math.round(virtualHeight) : 0,
    ].join(':')
    // A board that opens (a note switch back) at another slice top than its predecessor closed at - the camera
    // restore scrolls after the first layout - takes the cached page and shifts it to its own slice (below, as any
    // scroll does): only the new rows are painted, not the whole page. Only for the same page, by signature.
    if (
      inline
      && !committedBitmapRef.current
      && !activeStrokeRef.current
      && !inkHydratingRef.current
      && !inkPaintJobRef.current
      && !committedPatchRef.current
      && !growRemap
    ) {
      const reusable = inkBitmapCache.peekPage(drawingIdRef.current || loadedDrawingIdRef.current, contentKey)
      if (
        reusable
        && reusable.topPx !== topPx
        && reusable.bitmap.width === pixelWidth
        && reusable.bitmap.height === pixelHeight
        && inkWindowShift(reusable.topPx, topPx, pixelHeight)
        && reusable.signature === inkModelSignature(paintStrokes())
        && swapInkBuffer(committedCanvas, reusable.bitmap)
      ) {
        const coverage = reusable.coverage as MarkerCoverage | null
        markerCoverageRef.current = coverage ? { ...coverage, mask: coverage.mask.slice() } : null
        committedBitmapRef.current = { key: contentKey, topPx: reusable.topPx }
        committedCanvasDirtyRef.current = false
      }
    }
    const held = committedBitmapRef.current
    // A provisional bitmap is reused only while the pen is down; after the
    // lift the page is repainted exactly (the heavy job on a heavy page).
    const shift = held && !committedCanvasDirtyRef.current && held.key === contentKey
      && !(held.provisional && !activeStrokeRef.current)
      ? inkWindowShift(held.topPx, topPx, pixelHeight)
      : null
    const markInkPainted = () => {
      // The first paint of an empty board is not the note's page while its saved ink is still being read.
      if (!inkHydratingRef.current && !inkPendingRef.current) markInkReadyRef.current()
      // For the tab snapshot: when the page last showed its ink (an empty page paints nothing worth waiting for).
      if (inline && strokesRef.current.length > 0) boardRef.current?.setAttribute('data-ink-painted-at', String(performance.now()))
    }
    const painting = inkPaintJobRef.current
    // A job without a queued frame is dead: it must not stand in for a repaint.
    const samePaint = keepsInkPaintJob(painting, {
      key: contentKey,
      strokes: paintStrokes(),
      dirty: committedCanvasDirtyRef.current,
      activeStroke: Boolean(activeStrokeRef.current),
    })
    const pendingErase = committedPatchRef.current
    committedPatchRef.current = null
    const eraseHole = decideCommittedEraseHole({
      patchMatchesStrokes: Boolean(pendingErase && pendingErase.strokes === strokesRef.current),
      held: Boolean(held),
      keyMatches: Boolean(held && held.key === contentKey),
      topMatches: Boolean(held && held.topPx === topPx),
      resized: committedResized,
      activeStroke: Boolean(activeStrokeRef.current),
      budgetCleared: Boolean(painting?.cleared),
    })
    const eraseBitmapReady = eraseHole.punch
    let erasePatch: { x: number; y: number; width: number; height: number } | null = null
    let eraseOutside = false
    if (eraseBitmapReady && pendingErase) {
      const x0 = Math.max(0, pendingErase.rect.x0 - 1)
      const y0 = Math.max(0, pendingErase.rect.y0 - topPx - 1)
      const x1 = Math.min(pixelWidth, pendingErase.rect.x1 + 1)
      const y1 = Math.min(pixelHeight, pendingErase.rect.y1 - topPx + 1)
      if (x1 - x0 >= 1 && y1 - y0 >= 1) erasePatch = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
      else eraseOutside = true
    }
    /**
     * The whole page in one pass on the visible bitmap, which is resized (and
     * cleared) first: every repaint that is not a heavy job, and the way out
     * when the offscreen page cannot be had or a job fails.
     */
    const paintInPlace = () => {
      cancelInkPaint()
      showCommittedPlan()
      if (committedCanvas.width !== pixelWidth) committedCanvas.width = pixelWidth
      if (committedCanvas.height !== pixelHeight) committedCanvas.height = pixelHeight
      markerCoverageRef.current = renderDocument(
        committedCanvas,
        paintStrokes(),
        paperStyle,
        settings.smoothing,
        pixelWidth,
        pixelHeight,
        !inline,
        sourceWidth,
        inkWindow,
        paintLayoutWidth || layoutWidth,
        null,
        settings.paperSquareMm,
        markerCoverageRef.current,
      )
      committedBitmapRef.current = { key: contentKey, topPx }
      committedCanvasDirtyRef.current = false
      markInkPainted()
    }
    const heavyPaint = !samePaint
      && !shift
      && !erasePatch
      && !eraseOutside
      && !activeStrokeRef.current
      && inkPageIsHeavy(paintStrokes())
    const heavyRepaint = heavyPaint && !openPaintRef.current
    // The opening page's one pass, at the layout its first frame shows.
    const openPaintLater = heavyPaint && openPaintRef.current && !openPaintNowRef.current
    // A grow under the pen on a heavy page: the bitmap held every stroke at
    // the old layout, so a copy into the new one stands in for the repaint
    // that would otherwise run whole in this pointer event.
    const growPlan = growRemap
      && !samePaint
      && !shift
      && !erasePatch
      && !eraseOutside
      && !pendingErase
      && activeStrokeRef.current
      && heldBeforeResize
      && heldBeforeResize.topPx === growRemap.from.topPx
      && !inkPaintJobRef.current
      && committedCanvas.width === growRemap.from.width
      && committedCanvas.height === growRemap.from.height
      && inkPageIsHeavy(paintStrokes())
      ? planHeldInkRemap(growRemap.from, { width: pixelWidth, height: pixelHeight, virtualHeight, topPx }, growRemap.x, growRemap.y)
      : null
    // A page this board's drawing showed before a note switch, unchanged:
    // its bitmap comes back from the cache instead of a repaint
    // (lib/inkBitmapCache). Cheap checks first; the ink signature last.
    const cachedId = inline && !inkHydratingRef.current ? drawingIdRef.current || loadedDrawingIdRef.current : null
    const cachedCandidate = cachedId
      && !samePaint
      && !shift
      && !erasePatch
      && !eraseOutside
      && !growPlan
      && !activeStrokeRef.current
      ? inkBitmapCache.peek(cachedId, contentKey, topPx)
      : null
    const cachedInk = cachedCandidate
      && cachedCandidate.bitmap.width === pixelWidth
      && cachedCandidate.bitmap.height === pixelHeight
      && cachedCandidate.signature === inkModelSignature(paintStrokes())
      ? cachedCandidate
      : null
    const restoreCachedInk = (entry: NonNullable<typeof cachedInk>) => {
      cancelInkPaint()
      // Resize and copy in one task, like the heavy job's swap: no frame shows a blank page.
      if (!swapInkBuffer(committedCanvas, entry.bitmap)) return false
      showCommittedPlan()
      // The entry stays: an open passes through a few layouts, and a later
      // redraw at this same page may take it again. The board gets its own
      // marker mask, since new marker ink writes into it.
      const coverage = entry.coverage as MarkerCoverage | null
      markerCoverageRef.current = coverage ? { ...coverage, mask: coverage.mask.slice() } : null
      committedBitmapRef.current = { key: contentKey, topPx }
      committedCanvasDirtyRef.current = false
      markInkPainted()
      return true
    }
    const remapHeldInk = (plan: NonNullable<typeof growPlan>) => {
      const buffer = inkBufferRef.current?.acquire(pixelWidth, pixelHeight) ?? null
      const context = buffer?.getContext('2d') ?? null
      if (!buffer || !context) return false
      context.save()
      try {
        context.setTransform(1, 0, 0, 1, 0, 0)
        context.globalAlpha = 1
        context.globalCompositeOperation = 'source-over'
        if (plan.unit) {
          context.drawImage(committedCanvas, plan.dx, plan.dy)
        } else {
          context.imageSmoothingEnabled = true
          context.imageSmoothingQuality = 'high'
          context.drawImage(committedCanvas, plan.dx, plan.dy, committedCanvas.width * plan.scaleX, committedCanvas.height * plan.scaleY)
        }
      } finally {
        context.restore()
      }
      const swapped = swapInkBuffer(committedCanvas, buffer)
      inkBufferRef.current?.settle()
      if (!swapped) return false
      showCommittedPlan()
      // The marker mask no longer lines up; the exact repaint after the lift rebuilds it.
      let coverage: MarkerCoverage | null = null
      for (const band of plan.bands) {
        coverage = renderDocument(
          committedCanvas,
          paintStrokes(),
          paperStyle,
          settings.smoothing,
          pixelWidth,
          pixelHeight,
          false,
          sourceWidth,
          inkWindow,
          paintLayoutWidth || layoutWidth,
          band,
          settings.paperSquareMm,
          coverage,
        )
      }
      markerCoverageRef.current = coverage
      committedBitmapRef.current = { key: contentKey, topPx, provisional: true }
      committedCanvasDirtyRef.current = false
      markInkPainted()
      return true
    }
    // The picture on screen does not hold every visible row of the sheet (a
    // zoom out past the slice it was painted for) and a paint across frames
    // would leave those rows without ink until it is done: paint the planned
    // slice in this task instead. Rare, and a late frame beats missing ink.
    // Only for the page that is on screen: a note that is just opening has
    // its own first paint.
    const shownRows = committedShownRef.current
    const visibleRows = inline ? inkVisibleRef.current : null
    const coverNow = Boolean(
      shownRows
      && visibleRows
      && committedPlan
      && shownRows.drawing === shownDrawing
      && !inkHydratingRef.current
      && !activeStrokeRef.current
      && !inkRowsCoverVisible(shownRows, visibleRows, layoutHeight)
      && inkRowsCoverVisible(committedPlan, visibleRows, layoutHeight),
    )
    if (coverNow && (samePaint || heavyRepaint)) {
      paintInPlace()
    } else if (samePaint) {
      // This page is still filling in across frames. A scroll uses the same
      // picture, so it must not clear the bitmap and start again.
    } else if (shift) {
      cancelInkPaint()
      // Same bitmap size: the rows move inside it and the box moves with them.
      showCommittedPlan()
      if (shift.dy !== 0) {
        shiftInkWindowBitmap(committedCanvas, shift.dy)
        const coverage = markerCoverageRef.current
        if (coverage && coverage.width === committedCanvas.width && coverage.height === committedCanvas.height) {
          shiftMarkerCoverage(coverage, shift.dy)
        } else {
          markerCoverageRef.current = null
        }
        markerCoverageRef.current = renderDocument(
          committedCanvas,
          paintStrokes(),
          paperStyle,
          settings.smoothing,
          pixelWidth,
          pixelHeight,
          false,
          sourceWidth,
          inkWindow,
          paintLayoutWidth || layoutWidth,
          shift.band,
          settings.paperSquareMm,
          markerCoverageRef.current,
        )
        committedBitmapRef.current = { key: contentKey, topPx, provisional: held?.provisional }
      }
      markInkPainted()
    } else if (erasePatch) {
      cancelInkPaint()
      markerCoverageRef.current = renderDocument(
        committedCanvas,
        paintStrokes(),
        paperStyle,
        settings.smoothing,
        pixelWidth,
        pixelHeight,
        !inline,
        sourceWidth,
        inkWindow,
        paintLayoutWidth || layoutWidth,
        null,
        settings.paperSquareMm,
        markerCoverageRef.current,
        erasePatch,
      )
      if (eraseHole.seal) committedBitmapRef.current = { key: contentKey, topPx, provisional: held?.provisional }
      committedCanvasDirtyRef.current = false
      markInkPainted()
    } else if (eraseOutside) {
      cancelInkPaint()
      if (eraseHole.seal) committedBitmapRef.current = { key: contentKey, topPx, provisional: held?.provisional }
      committedCanvasDirtyRef.current = false
      markInkPainted()
    } else if (growPlan && remapHeldInk(growPlan)) {
      // The page grew under the pen: the held picture was moved by one copy.
    } else if (cachedInk && restoreCachedInk(cachedInk)) {
      // The same page as before the note switch: shown from the cache.
    } else if (heavyRepaint) {
      cancelInkPaint()
      const strokes = paintStrokes()
      committedCanvasDirtyRef.current = false
      const slice: InkPaintSlice = {
        strokes,
        inkWindow,
        pixelWidth,
        pixelHeight,
        sourceWidth,
        layoutWidth: paintLayoutWidth || layoutWidth,
        paperStyle,
        smoothing: settings.smoothing,
        squareMm: settings.paperSquareMm,
        includePaper: !inline,
      }
      // Slices paint into an offscreen page; the visible bitmap keeps showing
      // the last full page (at its old size) and is replaced in one step when
      // the job is done.
      const buffer = inkBufferRef.current?.acquire(pixelWidth, pixelHeight) ?? null
      if (!buffer) {
        // No offscreen page to be had (no usable 2D context, out of memory):
        // one pass on the visible bitmap, as before the double buffer.
        paintInPlace()
      } else {
        // The visible bitmap is stale until the swap: never trust its seal.
        committedBitmapRef.current = null
        const jobPlan = committedPlan
        const spare = spareInkCoverageRef.current
        spareInkCoverageRef.current = null
        const job: InkPaintJob = {
          key: contentKey,
          strokes,
          frame: 0,
          cleared: true,
          buffer,
          width: pixelWidth,
          height: pixelHeight,
          coverage: spare,
        }
        inkPaintJobRef.current = job
        const host: InkRepaintHost<MarkerCoverage, InkPaintJob> = {
          isCurrent: (running) => inkPaintJobRef.current === running,
          strokes: () => paintStrokes(),
          size: () => canvasPixelSizeRef.current,
          dirty: () => committedCanvasDirtyRef.current,
          paint: (running, from) => paintInkBudgetSlice(running.buffer, slice, running.coverage, from),
          // The finished page and its box in one task. The box is the one of
          // the slice this job painted, also when the plan moved on since.
          swap: (running) => {
            if (!swapInkBuffer(committedCanvas, running.buffer)) return false
            showCommittedPlan(jobPlan)
            return true
          },
          schedule: (run) => requestAnimationFrame(run),
          finished: (done) => {
            markerCoverageRef.current = done.coverage
            committedBitmapRef.current = { key: contentKey, topPx }
            inkPaintJobRef.current = null
            inkBufferRef.current?.settle()
            markInkPainted()
            if (!activeStrokeRef.current && liveCanvasHasInkRef.current) wipeLiveInk()
            if (canvasPixelSizeRef.current.topPx !== topPx) requestAnimationFrame(() => redrawRef.current())
          },
          dropped: (stale) => {
            // The page changed under the job (or its stroke list was replaced):
            // leave no dead job behind and paint what is on the page now.
            if (inkPaintJobRef.current === stale) cancelInkPaint()
            requestAnimationFrame(() => redrawRef.current())
          },
          failed: (broken, error) => {
            console.error('The heavy ink repaint failed; painting the page in one pass.', error)
            if (inkPaintJobRef.current === broken) cancelInkPaint()
            // Whatever the offscreen page holds is not the page: free it, show nothing from it.
            inkBufferRef.current?.release()
            try {
              paintInPlace()
            } catch (paintError) {
              committedCanvasDirtyRef.current = true
              committedBitmapRef.current = null
              console.error('The ink page could not be painted in one pass either.', paintError)
              return
            }
            if (!activeStrokeRef.current && liveCanvasHasInkRef.current) wipeLiveInk()
          },
        }
        stepInkRepaint(job, 0, host)
      }
    } else if (openPaintLater) {
      committedCanvasDirtyRef.current = true
      // An opening page has no picture of its own yet: its box is set at once.
      showCommittedPlan()
      if (!openPaintFrameRef.current) {
        openPaintFrameRef.current = requestAnimationFrame(() => {
          openPaintFrameRef.current = 0
          openPaintNowRef.current = true
          committedCanvasDirtyRef.current = true
          redrawRef.current()
          // A resize observer later in this frame paints in one pass too;
          // from the next frame on a heavy repaint is the sliced job again.
          requestAnimationFrame(() => {
            openPaintNowRef.current = false
            openPaintRef.current = false
          })
        })
      }
    } else {
      paintInPlace()
    }

    const context = canvas.getContext('2d', { alpha: true })
    if (!context) return
    context.imageSmoothingEnabled = !activeStrokeRef.current
    context.imageSmoothingQuality = activeStrokeRef.current ? 'low' : 'high'
    const activeStroke = activeStrokeRef.current
    if (!activeStroke) {
      // A heavy page is still filling the offscreen page: the visible bitmap
      // does not show the last stroke yet (a direct commit was refused or
      // failed), so the live copy stays and the swap wipes it.
      if (liveCanvasHasInkRef.current && !mayWipeLiveInkAfterRedraw({ committedPaintRunning: Boolean(inkPaintJobRef.current) })) return
      // Nothing live: the layer is already blank unless something painted
      // since the last wipe — clearing a multi-viewport bitmap is not free.
      if (liveCanvasHasInkRef.current) {
        context.setTransform(1, 0, 0, 1, 0, 0)
        context.clearRect(0, 0, canvas.width, canvas.height)
      }
      activeRenderedPointCountRef.current = 0
      liveCanvasHasInkRef.current = false
      liveInkBoundsRef.current = null
      liveVolatileRectRef.current = null
      return
    }
    paintLiveInk(context, activeStroke, [])
  }, [cancelInkPaint, inline, paintLiveInk, paperStyle, redrawViewportRaster, settings.paperSquareMm, settings.smoothing, sourceHeight, sourceWidth, wipeLiveInk])
  // Frames that outlive a render (a job's follow-up repaint) call the newest redraw.
  redrawRef.current = redraw

  const onInkActivityRef = useRef(onInkActivity)
  onInkActivityRef.current = onInkActivity
  const noteLinksRef = useRef<readonly NoteLinkRecord[]>(noteLinks ?? [])
  noteLinksRef.current = noteLinks ?? []
  const onNoteLinksExtentRef = useRef(onNoteLinksExtent)
  onNoteLinksExtentRef.current = onNoteLinksExtent
  const textFieldsRef = useRef<readonly NoteTextField[]>(textFields ?? [])
  textFieldsRef.current = textFields ?? []
  const onTextFieldsExtentRef = useRef(onTextFieldsExtent)
  const onPlacesOfFileRef = useRef(onPlacesOfFile)
  onPlacesOfFileRef.current = onPlacesOfFile
  // A board that goes takes its unsaved page along; the places on it go too.
  useEffect(() => () => { if (viewGrownRef.current) onPlacesOfFileRef.current?.() }, [])
  const onPageBoxAppliedRef = useRef(onPageBoxApplied)
  onPageBoxAppliedRef.current = onPageBoxApplied
  onTextFieldsExtentRef.current = onTextFieldsExtent
  const onBoxStepsExtentRef = useRef(onBoxStepsExtent)
  onBoxStepsExtentRef.current = onBoxStepsExtent
  const onSectionTitleOutRef = useRef(onSectionTitleOut)
  onSectionTitleOutRef.current = onSectionTitleOut
  /** Text boxes of titles that are back on their band. They go once a save has the band in it: a file holds the title at every moment. */
  const titlesAfterRef = useRef<(() => void)[]>([])

  /** Every path that adds a finished stroke to the page passes through here. */
  const noteStrokeDrawn = useCallback((stroke: InkStroke) => {
    const report = onInkActivityRef.current
    if (!report) return
    const width = sourceWidthRef.current
    const height = sourceHeightRef.current
    report({
      kind: 'stroke',
      stroke: {
        durationMs: strokeDurationMs(stroke),
        lengthMm: strokeLengthMm(stroke, width, height),
        points: stroke.points.length,
        purpose: stroke.purpose === 'art' ? 'art' : 'handwriting',
        color: stroke.color,
        brush: stroke.purpose === 'art' ? stroke.brush ?? 'art' : 'pen',
      },
    })
  }, [])

  const noteStrokesErased = useCallback((removed: number) => {
    if (removed > 0) onInkActivityRef.current?.({ kind: 'erase', removed })
  }, [])

  const commitStrokeToCanvas = useCallback((stroke: InkStroke): boolean => {
    noteStrokeDrawn(stroke)
    if (viewportRasterRef.current) {
      // The stroke is already in strokesRef: the scene diff sees one appended
      // stroke and paints only its region, in this same event.
      committedCanvasDirtyRef.current = true
      const placement = viewportPlacementRef.current
      if (!placement) return false
      syncViewportScene(canvasPixelSizeRef.current.layoutWidth, canvasPixelSizeRef.current.layoutHeight)
      paintViewportCommitted(placement)
      return true
    }
    const canvas = committedCanvasRef.current
    const { width, height, virtualHeight, layoutWidth } = canvasPixelSizeRef.current
    // While a heavy repaint runs, the visible bitmap is the old page (maybe at
    // the old pixel size or slice): the stroke stays on the live layer and the
    // repaint paints it into the new page.
    if (!canvas || !mayCommitStrokeToBitmap({
      placed: Boolean(width && height && virtualHeight),
      dirty: committedCanvasDirtyRef.current,
      committedPaintRunning: Boolean(inkPaintJobRef.current),
    })) return false
    const inkWindow = inkWindowRef.current
    if (!strokeIntersectsWindow(stroke, inkWindow)) return true
    const context = canvas.getContext('2d')
    if (!context) return false
    context.save()
    try {
      context.beginPath()
      context.rect(0, 0, width, height)
      context.clip()
      context.setTransform(1, 0, 0, 1, 0, -inkWindow.y0 * virtualHeight)
      let coverage = markerCoverageRef.current
      if (!coverage && inkStrokeNeedsMarkerCoverage(stroke)) {
        // The page had no marker ink, so its mask was never allocated; an empty one is the right start.
        coverage = createMarkerCoverage(canvas.width, canvas.height)
        markerCoverageRef.current = coverage
      }
      drawInkStroke(
        context,
        stroke,
        width,
        virtualHeight,
        settings.smoothing,
        1,
        sourceWidth,
        layoutWidth,
        stroke.points.length,
        coverage && coverage.width === canvas.width && coverage.height === canvas.height ? { coverage, stamp: true } : undefined,
      )
    } finally {
      context.restore()
    }
    return true
  }, [noteStrokeDrawn, paintViewportCommitted, settings.smoothing, sourceWidth, syncViewportScene])

  useEffect(() => {
    if (inline && !inputActive) {
      // Also ends a running conversion: its result would come back without the selection it belongs to.
      closeConversion()
      setTextToHandwritingOpen(false)
      setMathSolverSelection(null)
      setMathCorrectionSession(null)
      setMathCorrectorEnabled(false)
      clearRecognitionScope()
    }
  }, [clearRecognitionScope, closeConversion, inline, inputActive])

  const scheduleRedraw = useCallback(() => {
    if (drawFrameRef.current !== null) return
    drawFrameRef.current = requestAnimationFrame(() => {
      drawFrameRef.current = null
      redraw()
    })
  }, [redraw])

  const restoreUnmovedSelection = useCallback(() => {
    if (selectionOriginRef.current && !selectionMovedRef.current) {
      strokesRef.current = selectionOriginRef.current
      scheduleRedraw()
    }
    selectionOriginRef.current = null
    selectionMovedRef.current = false
    selectedStrokeIndexesRef.current = []
  }, [scheduleRedraw])

  useEffect(() => {
    let active = true
    void getHandwritingTrainingSampleCount()
      .then((count) => {
        if (active) setTrainingSampleCount(count)
      })
      .catch(() => {
        if (active) setTrainingSampleCount(null)
      })
    return () => { active = false }
  }, [])

  useEffect(() => {
    redraw()
  }, [redraw, revision])

  useEffect(() => () => {
    // The board is gone: no job may swap into it, and the offscreen page (a
    // second page-sized bitmap) goes back to the browser with it.
    if (openPaintFrameRef.current) cancelAnimationFrame(openPaintFrameRef.current)
    openPaintFrameRef.current = 0
    cancelInkPaint()
    inkBufferRef.current?.release()
  }, [cancelInkPaint])

  // A closing board leaves its finished page for the next board of the same
  // drawing (a note switch back): only a sealed, clean, idle heavy page.
  const snapshotCommittedInkRef = useRef<(canvas: HTMLCanvasElement | null) => void>(() => {})
  snapshotCommittedInkRef.current = (canvas) => {
    const drawing = drawingIdRef.current || loadedDrawingIdRef.current
    const held = committedBitmapRef.current
    if (!inline || !canvas || !drawing || !held || held.provisional) return
    if (
      viewportRasterRef.current
      || dirtyRef.current
      || committedCanvasDirtyRef.current
      || inkPaintJobRef.current
      || activeStrokeRef.current
      || liveCanvasHasInkRef.current
      || inkHydratingRef.current
      || inkLoadFailedRef.current
    ) return
    if (!canvas.width || !canvas.height || typeof createImageBitmap !== 'function') return
    if (!inkPageIsHeavy(strokesRef.current)) return
    // This runs in the commit that shows the next note. Its signature reads
    // every point of the page (tens of ms on a big one), so it is taken once
    // the window is idle; the closed board's strokes no longer change.
    const strokes = strokesRef.current
    const coverage = markerCoverageRef.current
    const generation = inkBitmapCache.generation()
    // The copy is taken now (the bitmap is read at the call); only the promise settles later.
    void createImageBitmap(canvas).then((bitmap) => {
      const store = () => {
        inkBitmapCache.put({
          drawingId: drawing,
          signature: inkModelSignature(strokes),
          contentKey: held.key,
          topPx: held.topPx,
          bitmap,
          coverage,
          coverageBytes: coverage?.mask.byteLength ?? 0,
        }, generation)
      }
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(store, { timeout: 1_000 })
      else window.setTimeout(store, 0)
    }, () => {})
  }
  useEffect(() => {
    // Refs are detached before a passive cleanup runs: hold the element itself.
    const canvas = committedCanvasRef.current
    const live = canvasRef.current
    return () => {
      snapshotCommittedInkRef.current(canvas)
      releaseClosedCanvases([canvas, live])
    }
  }, [])
  const cachePaperStyleRef = useRef(paperStyle)
  useEffect(() => {
    // Cached pages were painted for the old paper.
    if (cachePaperStyleRef.current === paperStyle) return
    cachePaperStyleRef.current = paperStyle
    inkBitmapCache.clear()
  }, [paperStyle])

  useEffect(() => {
    if (!initialDrawingJson) return
    // From here this run either takes the page synchronously, starts the
    // packed restore (inkHydratingRef), or fails it (inkLoadFailedRef).
    inkLoadPendingRef.current = false
    const openId = drawingId ?? null
    // The page of an earlier save of this board, handed back when the next save had begun: still its own. Taken for another
    // device's page, every stroke that has moved since (the sheet grew) came a second time, and an erased one came back.
    const savedAt = pagesSavedRef.current.findIndex((page) => page.drawingJson === initialDrawingJson)
    const echo = savedAt < 0 ? null : pagesSavedRef.current[savedAt]
    if (echo) pagesSavedRef.current = pagesSavedRef.current.slice(savedAt + 1)
    const authored = echo ? { id: openId, drawingJson: initialDrawingJson } : authoredSaveRef.current
    const step = drawingLoadStep({
      loadedId: loadedDrawingIdRef.current,
      loadedJson: loadedDrawingJsonRef.current,
      sourceId: openId,
      nextJson: initialDrawingJson,
      authored,
    })
    if (externalInkSeqRef.current !== handledExternalSeqRef.current && step !== 'mergeRemote') {
      // Not a merge (the page is loaded below, or it is the echo of a save): the count is taken, or a later merge would be met as this one.
      handledExternalSeqRef.current = externalInkSeqRef.current
      // Test-only: how a page that arrived was met when it is not a merge (the page is loaded below, or it is the echo of a save).
      const log = (window as unknown as { __inkExternalTrace?: unknown }).__inkExternalTrace
      if (Array.isArray(log)) log.push(`arrived page: step ${step}`)
    }
    if (step === 'mergeRemote' && externalInkSeqRef.current !== handledExternalSeqRef.current) {
      // The file changed under the open note: its new strokes join the board, which keeps its picture (no reload).
      handledExternalSeqRef.current = externalInkSeqRef.current
      applyExternalInk(initialDrawingJson, packedInk, 0)
      return
    }
    if (step === 'mergeRemote') {
      if (exportingCanvasRef.current || restoringCanvasRef.current) {
        // Not into the model an export is about to replace: after the restore, against the restored strokes.
        afterExportRef.current.push(() => mergeRemoteDocument(initialDrawingJson, openId))
        return
      }
      mergeRemoteDocument(initialDrawingJson, openId)
      return
    }
    /**
     * Takes the strokes appended to the page by another device. The page is judged at once against the page the board holds;
     * its new strokes then wait while a stroke is drawn or something of ours is unsaved or in flight, and go after whatever
     * was drawn meanwhile. Hands the page back to be loaded as a whole when it is not just more strokes at the end.
     */
    function applyExternalInk(json: string, packed: PackedInk | null | undefined, attempt: number, planned?: PlannedExternalInk) {
      window.clearTimeout(externalInkTimerRef.current)
      // Test-only: a check sets `window.__inkExternalTrace = []` and reads how each page that arrived was handled.
      const trace = (event: string) => { const log = (window as unknown as { __inkExternalTrace?: unknown }).__inkExternalTrace; if (Array.isArray(log)) log.push(event) }
      const refuse = (why = '') => { trace(`refused ${why}`); onExternalInkRefusedRef.current?.() }
      if (!planned) {
        // A PDF sheet re-anchors its ink when the page column changes, a note shared live holds its own record of the strokes:
        // neither is told about strokes that come in here, so they are loaded as a whole.
        if (resolvePaperElement()?.classList.contains('is-pdf-note')) { refuse('pdf'); return }
        if (liveAttachedRef.current) { refuse('live'); return }
        // No sheet around the board (it cannot tell a PDF sheet) and a page that has a PDF layout: loaded as a whole.
        if (!resolvePaperElement()?.closest('.unified-paper') && json.includes('"pdfLayout"')) { refuse('pdf'); return }
        let plan: ReturnType<typeof planExternalInk>
        let nextPage: Partial<DrawingDocument> & Record<string, unknown>
        try {
          const previousJson = loadedDrawingJsonRef.current
          if (!previousJson) { refuse('no base'); return }
          nextPage = JSON.parse(json) as typeof nextPage
          plan = planExternalInk(
            { page: JSON.parse(previousJson) as Record<string, unknown>, columns: loadedPackedRef.current?.columns },
            { page: nextPage, columns: packed?.columns },
            undefined,
            baseIsOwnSaveRef.current,
          )
        } catch {
          refuse('unreadable')
          return
        }
        if (plan.kind === 'replace') { refuse(plan.reason); return }
        let added: InkStroke[] = []
        if (plan.kind === 'append') {
          try {
            const list = nextPage.strokes as unknown[]
            added = safeInkStrokes(plan.add.map((index) => expandPackedStroke(list[index], packed ?? null)), initialColorRef.current)
          } catch {
            refuse('expand')
            return
          }
          if (added.length !== plan.add.length) { refuse('normalized'); return }
        }
        // `snapshot`: the strokes the board had when the page was judged, to tell afterwards whether it was edited meanwhile.
        planned = { added, nextPage, baseScale: { ...baseScaleRef.current }, snapshot: [...strokesRef.current], waited: false }
      }
      if (heldRef.current || insertingRef.current > 0 || activeStrokeRef.current || pendingSolverTapRef.current || dirtyRef.current || exportingCanvasRef.current || restoringCanvasRef.current || inkHydratingRef.current || inkPaintJobRef.current) {
        if (attempt === 0) trace(`waits ${[heldRef.current && 'held', insertingRef.current > 0 && 'insertion', activeStrokeRef.current && 'stroke', pendingSolverTapRef.current && 'dot', dirtyRef.current && 'dirty', exportingCanvasRef.current && 'export', restoringCanvasRef.current && 'restore', inkHydratingRef.current && 'hydrating', inkPaintJobRef.current && 'paint'].filter(Boolean).join(' ')}`)
        planned.waited = true
        const pending = planned
        externalInkTimerRef.current = window.setTimeout(() => applyExternalInk(json, packed, attempt + 1, pending), externalInkRetryDelay(attempt))
        return
      }
      const { added, nextPage, baseScale, snapshot, waited } = planned
      // The arrived page was made from the page the board held when it was judged, in that page's frame: the model has been
      // scaled since (the sheet was measured, it grew), by the same factor.
      const to = arrivedStrokeScale(frameScaleRef.current, baseScale)
      if (added.length && (to.x !== 1 || to.y !== 1 || to.bx !== 0 || to.by !== 0)) for (const stroke of added) for (const point of stroke.points) { point.x = point.x * to.x + to.bx; point.y = point.y * to.y + to.by }
      loadedDrawingJsonRef.current = json
      loadedPackedRef.current = packed ?? null
      takeInkVersion()
      baseIsOwnSaveRef.current = false
      baseScaleRef.current = baseScale
      if (!added.length) return
      // The board holds strokes the arrived page does not when it was edited while the page waited (drawn, erased, an undo) and
      // saved: that save replaced the file, so the union is still to be written or the file stays without the other device's strokes.
      const current = strokesRef.current
      const edited = waited || boardEditedSince(snapshot, current)
      strokesRef.current = [...current, ...added]
      beforeGestureRef.current = [...beforeGestureRef.current, ...added]
      // A step back must not take the other device's strokes with it: every earlier state holds them too, with what the
      // step carries (a section resize, the layers, a foreign erase) moved to the new state.
      undoRef.current = undoRef.current.map((step) => carryStepEntries(step, [...step, ...added], stepMapsRef.current))
      redoRef.current = redoRef.current.map((step) => carryStepEntries(step, [...step, ...added], stepMapsRef.current))
      if (typeof nextPage.searchTranscript === 'string') {
        // The other device's transcript only when it is newer than ours.
        const remoteAt = typeof nextPage.transcriptUpdatedAt === 'string' ? nextPage.transcriptUpdatedAt : ''
        const localAt = transcriptUpdatedAtRef.current ?? ''
        if (!localAt || (remoteAt && remoteAt > localAt)) {
          searchTranscriptRef.current = nextPage.searchTranscript
          setMarginTranscript(nextPage.searchTranscript)
          transcriptUpdatedAtRef.current = remoteAt || transcriptUpdatedAtRef.current
        }
      }
      indexedStrokeCountRef.current = handwritingStrokes(strokesRef.current).length
      openedInkKeyRef.current = null
      setOpenedRevision((current) => current + 1)
      bumpInkRevision({ updateTranscript: false, fromFile: true })
      if (edited) setDirty(true)
      updateHistoryState()
      trace(`added ${added.length}${edited ? ' (unsaved union)' : ''}`)
    }
    function mergeRemoteDocument(initialDrawingJson: string, openId: string | null) {
      const merged = strokesAfterRemoteJson(strokesRef.current, loadedDrawingJsonRef.current, initialDrawingJson)
      let added = merged.slice(strokesRef.current.length)
      if (added.length) {
        const page = JSON.parse(initialDrawingJson) as Partial<DrawingDocument>
        const here = { w: sourceWidthRef.current, h: sourceHeightRef.current, ox: sourceOriginXRef.current, oy: sourceOriginYRef.current }
        const from = { w: page.sourceWidth ?? here.w, h: page.sourceHeight ?? here.h, ox: page.sourceOriginX ?? here.ox, oy: page.sourceOriginY ?? here.oy }
        added = strokesNotOnBoard(added, from, strokesRef.current, here)
      }
      const normalized = safeInkStrokes(added.map((stroke) => {
        const raw = stroke as { baseWidth?: number; width?: number }
        return { ...stroke, baseWidth: raw.baseWidth ?? raw.width }
      }), initialColorRef.current)
      if (normalized.length) {
        // PDF: the other window may have saved with another sheet width or page column.
        movePdfInkIntoFrameRef.current(initialDrawingJson, normalized)
        strokesRef.current = [...strokesRef.current, ...normalized]
        beforeGestureRef.current = [...beforeGestureRef.current, ...normalized]
        // As in applyExternalInk: an undo or redo here must not take the other device's strokes away.
        undoRef.current = undoRef.current.map((step) => carryStepEntries(step, [...step, ...normalized], stepMapsRef.current))
        redoRef.current = redoRef.current.map((step) => carryStepEntries(step, [...step, ...normalized], stepMapsRef.current))
        bumpInkRevision({ updateTranscript: false, fromFile: true })
      }
      loadedDrawingJsonRef.current = initialDrawingJson
      loadedPackedRef.current = null
      takeInkVersion()
      baseScaleRef.current = { ...frameScaleRef.current }
      baseIsOwnSaveRef.current = false
      if (loadedDrawingIdRef.current !== openId) {
        loadedDrawingIdRef.current = openId
        if (openId) drawingIdRef.current = openId
      }
    }
    if (step === 'acknowledge') {
      loadedDrawingJsonRef.current = initialDrawingJson
      loadedPackedRef.current = packedInk ?? null
      // The page just saved is the model as it was when the save was handed over: later scaling counts from there.
      baseScaleRef.current = { ...(echo?.scale ?? authoredScaleRef.current) }
      baseIsOwnSaveRef.current = true
    }
    const sourceId = drawingId ?? null
    if (loadedDrawingIdRef.current === sourceId) return
    if (inkDocumentIsOwnSave(authored, sourceId, initialDrawingJson)) {
      // The first save gives a new page its id; the session then hands that
      // snapshot back. The live strokes are already ahead of it (an erase
      // during the save must not be undone by it), so it is only acknowledged.
      inkHydratingRef.current = false
      markInkReadyRef.current()
      loadedDrawingIdRef.current = sourceId
      if (sourceId) drawingIdRef.current = sourceId
      // The page this board made is on the sheet already. Without word of it the text boxes and links would wait for it unseen.
      onPageBoxAppliedRef.current?.()
      return
    }
    const token = ++inkOpenTokenRef.current
    let cancelled = false
    /** The page the strokes drawn before this one was read are on. */
    const pageBefore = { w: sourceWidthRef.current, h: sourceHeightRef.current, ox: sourceOriginXRef.current, oy: sourceOriginYRef.current }
    const failLoad = () => {
      if (cancelled || token !== inkOpenTokenRef.current) return
      // Drawn before the page was read, or still waiting for it: these strokes are on no page. They are handed on, not dropped.
      if (loadedDrawingIdRef.current === undefined && onUnsavedInkRef.current) {
        inkHydratingRef.current = false
        inkReadyRef.current = true
        flushPendingInkRef.current()
        if (strokesRef.current.length) onUnsavedInkRef.current(drawingPayloadRef.current(), 'unread')
      }
      loadedDrawingIdRef.current = sourceId
      loadedDrawingJsonRef.current = initialDrawingJson
      strokesRef.current = []
      sectionsRef.current = []
      sectionLeftoversRef.current = null
      setSections([])
      committedCanvasDirtyRef.current = true
      inkHydratingRef.current = false
      markInkReadyRef.current()
      // The note still holds that page. This board shows nothing of it, so it
      // must not write: no pen input, no save, and the extent the first
      // layout pass grew is not a change.
      inkLoadFailedRef.current = true
      setDirty(false)
      setNotice({ kind: 'error', text: 'Die gespeicherte Zeichnung konnte nicht gelesen werden.' })
      // No page box will come: the sheet as it is now is the note's.
      onPageBoxAppliedRef.current?.()
    }
    // The saved page box (size, origin pad, paper) is part of the first frame.
    // A packed page hydrates its strokes over several frames; until then the
    // sheet was only as tall as the text, the typed text sat without its
    // origin pad and the text boxes were laid out on that short sheet — all
    // of it jumped when the last chunk landed.
    const applyPageBox = (raw: Partial<DrawingDocument>) => {
      if (cancelled || token !== inkOpenTokenRef.current) return
      if (!pagePaperStyle && raw.paperStyle && raw.paperStyle in paperLabel) setPaperStyle(raw.paperStyle)
      // A PDF note's sheet is as tall as its pages, far past the writing page's cap on a long PDF: a saved height
      // refused here read every stroke against a stand-in page, and the next save wrote them collapsed at the top.
      const onPdfSheet = Boolean(raw.pdfLayout) || Boolean((surfaceRef.current?.closest('.unified-paper') ?? boardRef.current?.closest('.unified-paper'))?.classList.contains('is-pdf-note'))
      if (typeof raw.sourceHeight === 'number' && raw.sourceHeight >= WRITE_SLACK_HEIGHT && raw.sourceHeight <= (onPdfSheet ? PDF_SHEET_CAP_HEIGHT : MAX_SOURCE_HEIGHT)) {
        sourceHeightRef.current = raw.sourceHeight
        setSourceHeight(raw.sourceHeight)
      }
      if (typeof raw.sourceWidth === 'number' && raw.sourceWidth >= WRITE_SLACK_WIDTH && raw.sourceWidth <= MAX_SOURCE_WIDTH) {
        sourceWidthRef.current = raw.sourceWidth
        setSourceWidth(raw.sourceWidth)
      }
      if (typeof raw.sourceOriginX === 'number' && Number.isFinite(raw.sourceOriginX) && raw.sourceOriginX >= 0) {
        sourceOriginXRef.current = raw.sourceOriginX
      }
      if (typeof raw.sourceOriginY === 'number' && Number.isFinite(raw.sourceOriginY) && raw.sourceOriginY >= 0) {
        sourceOriginYRef.current = raw.sourceOriginY
      }
      // Saved 0–1 ink is relative to the saved page. The sheet takes that
      // page now — before the next redraw measures it — and a grow that
      // follows (fit to ink, sheet larger than the page) remaps from that
      // box, not from whatever this board measured before the document came.
      paintedLayoutRef.current = { w: sourceWidthRef.current, h: sourceHeightRef.current }
      // The page is the stored one again, so are its boxes and links, also when another board had grown it on screen.
      viewGrownRef.current = false
      const places = onPlacesOfFileRef.current?.()
      if (places) {
        noteLinksRef.current = places.links
        textFieldsRef.current = places.fields
      }
      inkHeldRef.current = Boolean((Array.isArray(raw.strokes) && raw.strokes.length) || (Array.isArray(raw.sections) && raw.sections.length))
      pendingGrowRemapRef.current = null
      // On a PDF the saved page also names the page column its ink was placed against; the first
      // measure of the pages moves the ink from there onto the column shown now (reanchorPdfInk).
      pdfSheetFrameRef.current = null
      pdfSavedInkRef.current = { sourceWidth: sourceWidthRef.current, sourceHeight: sourceHeightRef.current, ink: raw }
      applyInkExtentStylesRef.current(sourceHeightRef.current, sourceWidthRef.current)
      onPageBoxAppliedRef.current?.()
    }
    const applyLoaded = (
      raw: Partial<DrawingDocument>,
      strokes: InkStroke[],
      { sections: loadedSections, leftovers }: ReturnType<typeof readSections<InkStroke>>,
      history: { undo: InkStroke[][]; redo: InkStroke[][] },
    ) => {
      if (cancelled || token !== inkOpenTokenRef.current) return
      // Strokes drawn on the empty board after the read fallback (the page took longer than the timeout) go on top.
      const drawnMeanwhile = loadedDrawingIdRef.current === undefined ? strokesRef.current : []
      let placed = drawnMeanwhile
      if (placed.length) {
        // They stay where they were drawn, and each is a step of its own on top of the steps of the page.
        const page = { w: raw.sourceWidth ?? pageBefore.w, h: raw.sourceHeight ?? pageBefore.h, ox: raw.sourceOriginX ?? pageBefore.ox, oy: raw.sourceOriginY ?? pageBefore.oy }
        placed = placed.map((stroke) => placeStroke(stroke, pageBefore, page))
        for (let count = 0; count < placed.length; count += 1) pushInkUndoStep(history.undo, [...strokes, ...placed.slice(0, count)])
        history = { undo: history.undo, redo: [] }
      }
      strokesRef.current = inkStrokesAfterSlowLoad(strokes, placed)
      // Construction layers: the saved list (missing in a note that never used layers), one for every layer id a
      // stroke uses that the list lacks, and what this device chose to show.
      layerNoteKeyRef.current = sourceId ?? ''
      const loadedLayers = applyLayerView(
        reconcileConstructionLayers(readConstructionLayers(raw.constructionLayers), strokes),
        readLayerView(sourceId ?? ''),
      )
      const loadedActive = typeof raw.activeConstructionLayer === 'string' && loadedLayers.some((layer) => layer.id === raw.activeConstructionLayer)
        ? raw.activeConstructionLayer
        : loadedLayers[0].id
      layersRef.current = loadedLayers
      activeLayerRef.current = loadedActive
      setConstructionLayersState(loadedLayers)
      setActiveLayerIdState(loadedActive)
      sectionsRef.current = loadedSections
      sectionLeftoversRef.current = leftovers
      setSections(loadedSections)
      setSectionPlacing(null)
      applyPageBox(raw)
      if (typeof raw.createdAt === 'string') createdAtRef.current = raw.createdAt
      searchTranscriptRef.current = typeof raw.searchTranscript === 'string' ? raw.searchTranscript : ''
      setMarginTranscript(searchTranscriptRef.current)
      transcriptUpdatedAtRef.current = typeof raw.transcriptUpdatedAt === 'string' ? raw.transcriptUpdatedAt : null
      indexedStrokeCountRef.current = handwritingStrokes(strokes).length
      transcriptNeedsFullRebuildRef.current = false
      inkEditedRef.current = false
      pageEditedRef.current = drawnMeanwhile.length > 0
      openedInkKeyRef.current = canReadPages() ? inkReadingKey(strokes) : null
      setOpenedRevision((current) => current + 1)
      if (raw.detectedRecognitionMode === 'math' || raw.detectedRecognitionMode === 'text') {
        setRecognizedMode(raw.detectedRecognitionMode)
      }
      setMathSolverEnabled(raw.mathSolverEnabled === true)
      mathSolverHistoryRef.current = [
        ...sharedMathSolverHistory(),
        ...safeMathSolverHistory(raw.mathSolverHistory),
      ].slice(-24)
      setMathSolverSelection(null)
      setMathCorrectionSession(null)
      setMathCorrectorEnabled(false)
      undoRef.current = history.undo
      redoRef.current = history.redo
      // The board's first page: painted whole before the note's first frame.
      if (loadedDrawingIdRef.current === undefined && inkPageIsHeavy(strokes)) openPaintRef.current = true
      inkHydratingRef.current = false
      inkLoadFailedRef.current = false
      if (!inkPageIsHeavy(strokes)) markInkReadyRef.current()
      clearRecognitionScope()
      bumpInkRevision({ updateTranscript: false, fromFile: true })
      setDirty(drawnMeanwhile.length > 0)
      updateHistoryState()
      loadedDrawingIdRef.current = sourceId
      loadedPackedRef.current = packedInk ?? null
      takeInkVersion()
      frameScaleRef.current = { x: 1, y: 1, bx: 0, by: 0 }
      baseScaleRef.current = { x: 1, y: 1, bx: 0, by: 0 }
      authoredScaleRef.current = { x: 1, y: 1, bx: 0, by: 0 }
      baseIsOwnSaveRef.current = false
      loadedDepthRef.current = { undo: undoRef.current.length, redo: redoRef.current.length }
      joinCarriedInkRef.current()
      loadedDrawingJsonRef.current = initialDrawingJson
    }
    if (!packedInk?.columns) {
      try {
        // Undo steps name strokes by their place: another device may have added or erased some since.
        const document: unknown = withFittingInkHistory(JSON.parse(initialDrawingJson))
        if (!document || typeof document !== 'object') throw new Error('Kein Zeichnungsobjekt')
        const raw = document as Partial<DrawingDocument>
        // Ink beyond the page edge stays where it is: pinned to the edge, the next save would have flattened it for good.
        // The page grows around it on screen (fitLoadedPageRef). A PDF's sheet is its pages and does not grow for it.
        const bounds = { clampToSheet: false }
        const strokes = safeInkStrokes(raw.strokes, initialColorRef.current, bounds)
        const loadedSections = readSections<InkStroke>(raw.sections, (value) => safeInkStrokes(value, initialColorRef.current, { clampToSheet: false }))
        const history = decodeInkHistory(strokes, raw.inkHistory, (entry) => {
          const parsed = safeInkStrokes([entry], initialColorRef.current, bounds)
          return parsed.length === 1 ? parsed[0] : null
        })
        applyLoaded(raw, strokes, loadedSections, history)
      } catch {
        failLoad()
      }
      return
    }
    // A packed page restores a few thousand points per frame. The pen stays
    // off until that model and its first paint exist, so an eraser cannot
    // land on a half-loaded stroke.
    inkReadyRef.current = false
    inkHydratingRef.current = true
    boardRef.current?.setAttribute('data-ink-restoring', '')
    const columns = packedInk
    // A board that shows nothing yet (the note is opening) takes the whole
    // page in this pass, before the note's first frame paints: restored over
    // frames, the note showed its text without any ink for a third of a
    // second (most of it waiting for frames, not working), and its first
    // layout widened the empty page and rewrote the note. Only a page too big
    // to read in one pass still restores across frames.
    const openInOnePass = loadedDrawingIdRef.current === undefined
      && !strokesRef.current.length
      && packedInkPoints(columns) <= INK_OPEN_ONE_PASS_POINTS
    const yieldFrame = () => new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve())
    })
    // The restore, written once: it yields where a restore across frames
    // waits for the next frame, and an open in one pass runs straight through.
    function* readChunk(list: unknown, marks?: string[], each?: (stored: unknown, safe: InkStroke[]) => void): Generator<void, InkStroke[]> {
      if (!Array.isArray(list)) return []
      const out: InkStroke[] = []
      let points = 0
      let started = performance.now()
      let finished = 0
      for (const entry of list) {
        const stored = expandPackedStroke(entry, columns)
        marks?.push(inkStrokeMark(stored))
        const safe = safeInkStrokes([stored], initialColorRef.current, { clampToSheet: false })
        each?.(stored, safe)
        for (const stroke of safe) {
          out.push(stroke)
          points += stroke.points.length
        }
        finished += 1
        if (points >= 4000 || !frameBudgetOpen(started, performance.now(), finished)) {
          yield
          points = 0
          started = performance.now()
          finished = 0
        }
      }
      return out
    }
    /**
     * The strokes inside the sections come back as they are stored, also those the board cannot show: they are written
     * back like that (`readSections`), and a packed one means nothing without its columns. `usable`: what is shown of each.
     */
    function* expandHidden(value: unknown, usable: Map<unknown, InkStroke[]>): Generator<void, void> {
      if (!Array.isArray(value)) return
      const plain = (entry: unknown): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry) && !('famdOpen' in (entry as object))
      // Also a stroke where no reader looks for one.
      const expandRest = (entry: Record<string, unknown>, walked: readonly string[]) => {
        for (const key of Object.keys(entry)) if (!walked.includes(key)) entry[key] = expandPackedInk(entry[key], columns)
      }
      for (const [index, entry] of value.entries()) {
        if (!plain(entry)) { value[index] = expandPackedInk(entry, columns); continue }
        const { hidden } = entry
        if (!plain(hidden)) { expandRest(entry, []); continue }
        expandRest(entry, ['hidden'])
        const lists = ['strokes', 'sections'].filter((key) => Array.isArray(hidden[key]))
        expandRest(hidden, lists)
        if (Array.isArray(hidden.strokes)) {
          const list: unknown[] = []
          yield* readChunk(hidden.strokes, undefined, (stored, safe) => {
            list.push(stored)
            usable.set(stored, safe)
          })
          hidden.strokes = list
        }
        yield* expandHidden(hidden.sections, usable)
      }
    }
    function* restorePacked(raw: Partial<DrawingDocument>): Generator<void, void> {
      const marks: string[] = []
      const strokes = yield* readChunk(raw.strokes, raw.inkHistory?.page ? marks : undefined)
      const usable = new Map<unknown, InkStroke[]>()
      yield* expandHidden(raw.sections, usable)
      const loadedSections = readSections<InkStroke>(raw.sections, (value) => (
        Array.isArray(value) ? value.flatMap((stroke) => usable.get(stroke) ?? []) : []
      ))
      const encoded = fittingInkHistory(raw, (_stroke, index) => marks[index])
      let history = { undo: [] as InkStroke[][], redo: [] as InkStroke[][] }
      if (encoded && typeof encoded === 'object' && Array.isArray(encoded.extras)) {
        const extras = yield* readChunk(encoded.extras)
        history = extras.length === encoded.extras.length
          ? decodeInkHistory(strokes, { ...encoded, extras }, (entry) => (
            entry && typeof entry === 'object' ? entry as InkStroke : null
          ))
          : history
      }
      applyLoaded(raw, strokes, loadedSections, history)
    }
    let packedRaw: Partial<DrawingDocument>
    try {
      const document: unknown = JSON.parse(initialDrawingJson)
      if (!document || typeof document !== 'object') throw new Error('Kein Zeichnungsobjekt')
      packedRaw = document as Partial<DrawingDocument>
    } catch {
      failLoad()
      return () => { cancelled = true }
    }
    applyPageBox(packedRaw)
    const restore = restorePacked(packedRaw)
    if (openInOnePass) {
      try {
        while (!restore.next().done) {
          // No frame to wait for: the note's first frame shows the whole page.
        }
      } catch {
        failLoad()
      }
      return () => { cancelled = true }
    }
    void (async () => {
      try {
        while (!restore.next().done) {
          await yieldFrame()
          if (cancelled || token !== inkOpenTokenRef.current) return
        }
        // The page was fitted to its ink before that was read (the effect below).
        fitLoadedPageRef.current()
      } catch {
        failLoad()
      }
    })()
    return () => { cancelled = true }
  }, [bumpInkRevision, clearRecognitionScope, drawingId, initialDrawingJson, packedInk, setDirty, updateHistoryState])
  // The file was rewritten with the same ink (a text, statistics): the board's page is that version as well.
  useEffect(() => {
    if (inkVersion && initialDrawingJson && loadedDrawingJsonRef.current === initialDrawingJson) inkVersionRef.current = inkVersion
  }, [initialDrawingJson, inkVersion])

  const pageLateToldRef = useRef(false)
  // A board opened for a note switch holds no page until the note's ink is read; the pen waits for it (strokes made
  // meanwhile are kept by the pointer-down and replayed). A read with no ink makes the empty page the note's.
  useEffect(() => {
    if (inkPending) {
      // A read that never answers must not leave the pen dead.
      const timer = window.setTimeout(() => {
        if (!inkReadyRef.current && !inkHydratingRef.current) markInkReadyRef.current()
        pageLateToldRef.current = true
        setNotice({ kind: 'info', text: PAGE_LATE_NOTICE })
      }, 10_000)
      return () => window.clearTimeout(timer)
    }
    // Only after it was shown: every other opening is spared the state change.
    if (pageLateToldRef.current) setNotice((current) => (current?.text === PAGE_LATE_NOTICE ? null : current))
    pageLateToldRef.current = false
    if (!initialDrawingJson && !inkReadyRef.current && !inkHydratingRef.current) markInkReadyRef.current()
    if (!initialDrawingJson) joinCarriedInkRef.current()
    // The note has no ink: what was drawn while that was not known yet is its page now.
    if (!initialDrawingJson && dirtyRef.current) void saveLatestRef.current()
    return undefined
  }, [inkPending, initialDrawingJson])

  useEffect(() => {
    if (!initialDrawingJson && !mathSolverHistoryRef.current.length) {
      mathSolverHistoryRef.current = sharedMathSolverHistory()
    }
  }, [initialDrawingJson])

  /**
   * Paper rect for one pen sample, measured every time. A rect kept for the
   * stroke went stale whenever the sheet moved without a scroll, resize or
   * size event reaching it first (a bar above the note, a sidebar sliding, a
   * camera pin run from a frame callback), and every later sample of the
   * stroke landed that far from the pen. Reading offsetWidth/offsetHeight
   * already settles layout, so the rect read after it costs next to nothing.
   */
  const readOriginSurface = useCallback((el: HTMLElement) => {
    const offsetWidth = el.offsetWidth
    const offsetHeight = el.offsetHeight
    const rect = el.getBoundingClientRect()
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, offsetWidth, offsetHeight }
  }, [])

  /** The page on screen, for a tap that is measured in screen px. A turned page has a wider box around it than it is wide. */
  const tapView = useCallback((): TapView | null => {
    const canvas = canvasRef.current
    const sheet = (inline ? canvas?.closest<HTMLElement>('.unified-paper') ?? surfaceRef.current : null) ?? canvas
    if (!sheet?.offsetWidth || !sheet.offsetHeight) return null
    const turn = viewRotationRef.current * Math.PI / 180
    const shown = sheet.getBoundingClientRect().width / (sheet.offsetWidth * Math.abs(Math.cos(turn)) + sheet.offsetHeight * Math.abs(Math.sin(turn)))
    const width = sheet.offsetWidth * shown
    return { width, height: sheet.offsetHeight * shown, scale: width / Math.max(1, sourceWidthRef.current) }
  }, [inline])

  const pointFromEvent = useCallback((event: PointerEvent, preview = false): StrokePoint | null => {
    const canvas = canvasRef.current
    const originEl = (inline
      ? ((canvas?.closest('.unified-paper') as HTMLElement | null)
        ?? (surfaceRef.current)
        ?? (canvas?.closest('.lw-canvas-surface') as HTMLElement | null))
      : null) ?? canvas
    if (!originEl) return null
    // A predicted sample must not rescale the page or move the last real
    // point. That mutation is what flashed a spike and then put the ink back.
    if (!preview) commitPendingGrowRemapRef.current(originEl.offsetWidth, originEl.offsetHeight)
    const surface = readOriginSurface(originEl)
    const leftover = pendingGrowRemapRef.current
    const lastLive = activeStrokeRef.current?.points.at(-1)
    let mapped = !preview && leftover && lastLive
      ? (() => {
        const continued = growLiveInkAndMapNext(
          lastLive,
          leftover.prevH,
          leftover.nextH,
          event,
          surface,
          viewRotationRef.current,
          leftover.prevLayoutH,
          originEl.offsetHeight,
          leftover.prevW,
          leftover.nextW,
          leftover.prevLayoutW,
          originEl.offsetWidth,
        )
        if (continued.last.remapped) {
          lastLive.x = continued.last.x
          lastLive.y = continued.last.y
        }
        if (continued.jumped) return null
        return continued.next
      })()
      : (inline
        ? mapClientToSheet(event, surface, viewRotationRef.current)
        : mapClientToPaperPoint(event, surface, viewRotationRef.current))
    if (!mapped) {
      // The page mapper rejects a ghost coordinate. The unclamped fallback
      // would still aim a one-frame preview at that ghost.
      if (preview) return null
      const fallback = inline ? mapClientToPage(event.clientX, event.clientY, surface) : null
      if (!fallback) return null
      mapped = {
        x: fallback.x,
        y: fallback.y,
        t: Math.round((event.timeStamp ?? 0) * 100) / 100,
        pressure: effectivePressure(event),
        tiltX: event.tiltX ?? 0,
        tiltY: event.tiltY ?? 0,
        pointerType: event.pointerType || 'mouse',
      }
    }
    if (inline && mapped) {
      const paper = originEl.closest('.unified-paper') as HTMLElement | null
      if (paper?.classList.contains('is-pdf-note')) {
        // Only x and y are used here, and they come from the overlay box alone.
        // Measuring every page's box on each pen sample cost 2.5–5.3 ms per
        // sample on a 2,000-page PDF, so writing on a long PDF fell behind the pen.
        const overlayHit = pdfOverlayPointFromClient(event.clientX, event.clientY, surface)
        if (overlayHit) {
          mapped = { ...mapped, x: overlayHit.x, y: overlayHit.y }
        }
      }
    }

    const width = Math.max(1, canvas?.offsetWidth ?? originEl.offsetWidth)
    const height = Math.max(1, canvas?.offsetHeight ?? originEl.offsetHeight)
    const paperW = Math.max(1, originEl.offsetWidth)
    const paperH = Math.max(1, originEl.offsetHeight)
    const surfacePoint = inkPointOnWriteSurface(mapped, surface, { width, height })
    if (!surfacePoint) return null
    // Inline: 0–1 of the overlay surface. Never rescale by a windowed bitmap
    // (that mapped PDF page 2 onto page 1). Standalone board still uses the canvas.
    let x = inline ? surfacePoint.x : clamp(surfacePoint.x * paperW / width)
    let y = inline ? surfacePoint.y : clamp(surfacePoint.y * paperH / height)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    const guides: DraftingToolState[] = []
    if (rulerPoseRef.current) guides.push({ kind: 'ruler', pose: rulerPoseRef.current })
    if (setSquarePoseRef.current) guides.push({ kind: 'setSquare', pose: setSquarePoseRef.current })
    if (compassPoseRef.current) guides.push({ kind: 'compass', pose: compassPoseRef.current })
    if (!preview && guides.length && !selectionStartRef.current && gestureToolRef.current !== 'eraser') {
      const drafting = draftingSettingsRef.current
      const snapped = snapToDraftingTools(
        x,
        y,
        guides,
        sourceWidthRef.current,
        sourceHeightRef.current,
        draftingLockRef.current,
        { width: paperW, height: paperH },
        { thresholdMm: magnetThresholdMm(drafting.magnet) },
      )
      if (snapped) {
        x = snapped.x
        y = snapped.y
        draftingLockRef.current = { kind: snapped.kind, edgeIndex: snapped.edgeIndex }
        if (snapped.kind !== 'compass') {
          const host = snapped.kind === 'ruler' ? rulerPoseRef.current : setSquarePoseRef.current
          // A stroke that ends near a picked point lands exactly on it.
          if (host?.throughA) {
            const hit = snapToThroughPoints(x, y, host, sourceWidthRef.current, sourceHeightRef.current, magnetThresholdMm(drafting.magnet))
            if (hit) {
              x = hit.x
              y = hit.y
            }
          }
          // The parallel shift reference follows the ruler edge that is being drawn on.
          if (snapped.kind === 'ruler' && host?.parallel && (host.parallelEdge ?? 0) !== snapped.edgeIndex) {
            setDraftingPose('ruler', { ...host, parallelEdge: snapped.edgeIndex }, true)
          }
        }
        // The Geodreieck base reads from its centre mark, so that reading carries a sign.
        const centred = snapped.kind === 'setSquare' && snapped.edgeIndex === 0
        const text = snapped.kind === 'compass'
          ? `${draftingToolLabel('compass')} · r ${formatLength(snapped.millimetres, drafting.unit)} · ${formatHeading(snapped.angle)}`
          : `${draftingToolLabel(snapped.kind)} · ${formatLength(snapped.millimetres, drafting.unit, centred)} · ${formatDegrees(snapped.angle)}`
        const now = performance.now()
        const previous = draftingReadoutRef.current
        // A React render per pen sample is too dear while inking: refresh the
        // bubble when the reading changes and otherwise a few times a second.
        if (!previous || previous.text !== text || now - draftingReadoutAtRef.current > 90) {
          const nextReadout = { text, x, y }
          draftingReadoutRef.current = nextReadout
          draftingReadoutAtRef.current = now
          setDraftingReadout(nextReadout)
        }
      }
    }
    return {
      ...mapped,
      x,
      y,
    }
  }, [inline, readOriginSurface, setDraftingPose])

  const resolvePaperElement = useCallback((): HTMLElement | null => {
    const surface = surfaceRef.current
    return (surface?.closest('.unified-paper') ?? boardRef.current?.closest('.unified-paper')) as HTMLElement | null
  }, [])

  /** The sheet as it is laid out: the ink of a page stands at its fractions of that box (the source page can be higher). */
  const storedFrame = (): InkFrame => ({ w: sourceWidthRef.current, h: sourceHeightRef.current, ox: sourceOriginXRef.current, oy: sourceOriginYRef.current })
  const inkFrame = useCallback((): InkFrame => {
    const paper = resolvePaperElement()
    const [width, height] = [sourceWidthRef.current, sourceHeightRef.current]
    // A board that is being closed is off the sheet already: it was on this one.
    if (!paper?.offsetHeight) return inkFrameRef.current ?? { w: width, h: height, ox: sourceOriginXRef.current, oy: sourceOriginYRef.current }
    const [w, h] = [paper.offsetWidth, paper.offsetHeight]
    return { w, h, ox: sourceOriginXRef.current * w / width, oy: sourceOriginYRef.current * h / height }
  }, [resolvePaperElement])

  /**
   * The text of a step of an inserted note is there before its ink, and the pictures come or go after both: the sheet gets
   * higher or lower without a rescale. What is drawn meanwhile belongs where the pen was. True when a stroke was moved.
   */
  const keepStepInk = useCallback(() => {
    if (!stepInkRef.current.size) return false
    const paper = resolvePaperElement()
    let moved = false
    if (!paper?.offsetHeight || paper.classList.contains('is-pdf-note')) return false
    const [w, h] = [paper.offsetWidth, paper.offsetHeight]
    for (const [stroke, box] of stepInkRef.current) {
      const [scaleX, scaleY] = [box.w / w, box.h / h]
      if (Math.abs(scaleX - 1) < 1e-6 && Math.abs(scaleY - 1) < 1e-6) continue
      for (const point of stroke.points) { point.x *= scaleX; point.y *= scaleY }
      Object.assign(box, { w, h })
      moved = true
    }
    return moved
  }, [resolvePaperElement])

  /** `next` takes the place of a stroke (a held figure, tidied handwriting), in a step of an inserted note as well: it stays where that stroke was drawn, too. */
  const standForStepInk = useCallback((stroke: InkStroke, next: InkStroke) => {
    const box = stepInkRef.current.get(stroke)
    if (box) stepInkRef.current.set(next, { ...box })
    if (insertStep.drawn.has(stroke)) insertStep.drawn.add(next)
  }, [])

  /** A pen stroke joined the page while the app writes it: kept for the next board, where it stands now. */
  const carryStroke = useCallback((stroke: InkStroke) => {
    if (!heldRef.current) return
    const now = inkFrame()
    // Its points are fractions of the sheet they were last put on. That one can have changed its height since the last sample.
    const box = resolvePaperElement()?.classList.contains('is-pdf-note') ? null : stepInkRef.current.get(stroke)
    const frame = box ? { w: box.w, h: box.h, ox: now.ox * box.w / now.w, oy: now.oy * box.h / now.h } : now
    heldRef.current.carried.push(carriedStroke(stroke, frame))
  }, [inkFrame, resolvePaperElement])

  /**
   * Plan the ink slice for the current camera without painting. Returns true
   * when the slice changed and the canvases need a synchronous redraw(true).
   */
  const planInkWindowNow = useCallback((force = false) => {
    const current = inkWindowLayoutRef.current
    const currentLive = liveWindowLayoutRef.current
    const pen = livePenHintRef.current
    livePenHintRef.current = null
    if (!inline) {
      inkWindowLayoutRef.current = null
      liveWindowLayoutRef.current = null
      inkVisibleRef.current = null
      return current !== null || currentLive !== null
    }
    const paper = resolvePaperElement()
    const scroller = paper?.closest('.unified-note-view') as HTMLElement | null
    const measured = paper && scroller ? measureInkWindow(paper, scroller, viewRotationRef.current) : null
    if (!paper || !measured) {
      inkWindowLayoutRef.current = null
      liveWindowLayoutRef.current = null
      inkVisibleRef.current = null
      return current !== null || currentLive !== null
    }
    inkWindowViewportRef.current = measured.viewport.height
    inkVisibleRef.current = { top: measured.visible.top, bottom: measured.visible.bottom }
    if (viewportRasterRef.current) {
      // Viewport raster: no vertical slice, one box for both layers.
      inkWindowLayoutRef.current = null
      const boxPlan = planLiveInkWindow({
        paper: { width: paper.offsetWidth, height: paper.offsetHeight },
        viewport: measured.viewport,
        visible: measured.visible,
        current: currentLive,
        pen,
        force,
      })
      if (boxPlan.changed) liveWindowLayoutRef.current = boxPlan.window
      return boxPlan.changed || current !== null
    }
    const plan = planInkWindow({
      paperHeight: paper.offsetHeight,
      viewportHeight: measured.viewport.height,
      visible: measured.visible,
      current,
      force,
    })
    // The live slice is planned from the same measurement, so a scroll that
    // moves neither costs nothing beyond the two rects.
    const livePlan = planLiveInkWindow({
      paper: { width: paper.offsetWidth, height: paper.offsetHeight },
      viewport: measured.viewport,
      visible: measured.visible,
      current: currentLive,
      pen,
      force,
    })
    if (livePlan.changed) liveWindowLayoutRef.current = livePlan.window
    if (!plan.changed) return livePlan.changed
    inkWindowLayoutRef.current = plan.window
    return true
  }, [inline, resolvePaperElement])

  // The strokes were rescaled to a sheet that grew late (the typed text above them laid out on a slow open).
  // The pass that rescaled them, and the passes right after, keep the slice they planned for the sheet before:
  // the ink showed a few px squeezed until the next scroll re-sliced it. Once the sheet has been still for a
  // moment, the slice is planned again and the page painted again from the model.
  const settleRepaintTimerRef = useRef(0)
  scheduleSettleRepaintRef.current = () => {
    if (settleRepaintTimerRef.current) window.clearTimeout(settleRepaintTimerRef.current)
    settleRepaintTimerRef.current = window.setTimeout(() => {
      settleRepaintTimerRef.current = 0
      if (!mountedRef.current) return
      if (activeStrokeRef.current) {
        scheduleSettleRepaintRef.current()
        return
      }
      planInkWindowNow(true)
      canvasQualityKeyRef.current = ''
      committedCanvasDirtyRef.current = true
      redrawRef.current(true)
    }, INK_SETTLE_REPAINT_MS)
  }
  useEffect(() => () => {
    if (settleRepaintTimerRef.current) window.clearTimeout(settleRepaintTimerRef.current)
    settleRepaintTimerRef.current = 0
  }, [])

  /**
   * Move the ink slice with the camera. Box, bitmap and paint change in this
   * same call — a scheduled redraw left one frame with the old bitmap at the
   * new box, which is the "ink jumps, then comes back" the user saw on scroll.
   */
  const syncInkWindow = useCallback((force = false) => {
    // A full-sheet overlay does not move with scroll. Measuring the client
    // rects here forced a layout on every frame of an ordinary pan.
    if (
      !force
      && !viewportRasterRef.current
      && inkWindowLayoutRef.current === null
      && liveWindowLayoutRef.current === null
      && Math.abs(viewRotationRef.current) % 360 < 0.01
    ) return false
    if (!planInkWindowNow(force)) return false
    canvasQualityKeyRef.current = ''
    redraw(true)
    return true
  }, [planInkWindowNow, redraw])

  viewportRasterReadyRef.current = () => {
    viewportPlacementRef.current = null
    viewportPaintedRef.current = null
    viewportSceneRef.current = { width: 0, height: 0, smoothing: Number.NaN }
    planInkWindowNow(true)
    canvasQualityKeyRef.current = ''
    committedCanvasDirtyRef.current = true
    redraw(true)
  }

  // The viewport raster flag swaps the committed slice bitmap for Rust tiles.
  // The module loads on demand, so the default path never pays for it.
  useEffect(() => {
    if (!inline || !viewportRasterEnabled()) return undefined
    let cancelled = false
    void import('../lib/viewportRaster')
      .then(({ createViewportRaster }) => {
        if (cancelled) return
        viewportRasterRef.current = createViewportRaster(ART_SYMBOLS)
        viewportRasterReadyRef.current()
      })
      .catch((error: unknown) => {
        // The slice bitmap keeps painting.
        console.error('Viewport-Raster konnte nicht geladen werden.', error)
      })
    return () => {
      cancelled = true
      viewportRasterRef.current?.dispose()
      viewportRasterRef.current = null
      viewportPlacementRef.current = null
      viewportPaintedRef.current = null
    }
  }, [inline])

  /**
   * Visits every stroke point the board still holds — live strokes, the stroke
   * under the pen, undo and redo snapshots, the gesture snapshot and a pending
   * solver tap — exactly once. Snapshots share point objects with the live
   * strokes, but a stroke that was erased (or undone) lives only in history;
   * remapping the live array alone left those at pre-grow coordinates, so
   * undo after a grow brought them back shifted.
   */
  /** Stand-ins for placed pictures and text boxes, only while a section edit runs (`pictureStandIn`, `textFieldStandIn`). */
  const pictureStandInsRef = useRef<InkStroke[]>([])
  /** Layout px of the 0–1 sheet's height while those stand-ins are out (the paper lays the sheet out scaled). */
  const pictureSheetLayoutRef = useRef(0)
  /** The bands of undo steps that took them off the sheet. */
  const visitHeldBands = useCallback((visitStrokes: (strokes: readonly InkStroke[] | undefined) => void) => {
    for (const stack of [undoRef.current, redoRef.current]) for (const entry of stack) visitStrokes(resizeStepsRef.current.get(entry)?.held?.marks)
  }, [])
  const forEachTrackedPoint = useCallback((visit: (point: StrokePoint) => void) => {
    const seen = new Set<StrokePoint>()
    // Undo and redo snapshots share stroke objects. Skipping a stroke already
    // walked keeps a page grow from looking up every point once per snapshot
    // (80 snapshots × 320k samples). Points stay deduplicated for strokes that
    // share them.
    const seenStrokes = new Set<InkStroke>()
    const visitStrokes = (strokes: readonly InkStroke[] | null | undefined) => {
      if (!strokes) return
      for (const stroke of strokes) {
        if (seenStrokes.has(stroke)) continue
        seenStrokes.add(stroke)
        for (const point of stroke.points) {
          if (seen.has(point)) continue
          seen.add(point)
          visit(point)
        }
      }
    }
    visitStrokes(strokesRef.current)
    visitStrokes(pictureStandInsRef.current)
    if (activeStrokeRef.current) visitStrokes([activeStrokeRef.current])
    for (const snapshot of undoRef.current) visitStrokes(snapshot)
    for (const snapshot of redoRef.current) visitStrokes(snapshot)
    visitHeldBands(visitStrokes)
    visitStrokes(beforeGestureRef.current)
    if (heldRawRef.current) visitStrokes([heldRawRef.current.stroke])
    if (pausedInkRef.current?.heldRaw) visitStrokes([pausedInkRef.current.heldRaw.stroke])
    visitStrokes(recognitionStrokesRef.current)
    const tap = pendingSolverTapRef.current
    if (tap) {
      visitStrokes(tap.snapshot)
      visitStrokes([tap.stroke])
    }
    // Section edges are points too, so a grow, pad or rescale carries the bands along with the ink.
    for (const section of sectionsRef.current) {
      for (const edge of [section.top, section.bodyTop]) {
        if (seen.has(edge)) continue
        seen.add(edge)
        visit(edge)
      }
    }
    // Every caller moves the points it visits; cached stroke bounds are stale now.
    bumpInkGeometryEpoch()
  }, [visitHeldBands])

  /** Same holders as forEachTrackedPoint, stroke by stroke, for moves that depend on where a stroke starts. */
  const forEachTrackedStroke = useCallback((visit: (stroke: InkStroke) => void) => {
    const seen = new Set<InkStroke>()
    const visitStrokes = (strokes: readonly InkStroke[] | null | undefined) => {
      if (!strokes) return
      for (const stroke of strokes) {
        if (seen.has(stroke)) continue
        seen.add(stroke)
        visit(stroke)
      }
    }
    visitStrokes(strokesRef.current)
    visitStrokes(pictureStandInsRef.current)
    if (activeStrokeRef.current) visitStrokes([activeStrokeRef.current])
    for (const snapshot of undoRef.current) visitStrokes(snapshot)
    for (const snapshot of redoRef.current) visitStrokes(snapshot)
    visitHeldBands(visitStrokes)
    visitStrokes(beforeGestureRef.current)
    if (heldRawRef.current) visitStrokes([heldRawRef.current.stroke])
    if (pausedInkRef.current?.heldRaw) visitStrokes([pausedInkRef.current.heldRaw.stroke])
    visitStrokes(recognitionStrokesRef.current)
    const tap = pendingSolverTapRef.current
    if (tap) {
      visitStrokes(tap.snapshot)
      visitStrokes([tap.stroke])
    }
  }, [visitHeldBands])

  const scaleNormalizedSpace = useCallback((scaleX: number, scaleY: number) => {
    if (scaleX === 1 && scaleY === 1) return
    for (const box of stepInkRef.current.values()) { box.w /= scaleX; box.h /= scaleY }
    const map = frameScaleRef.current
    frameScaleRef.current = { x: map.x * scaleX, y: map.y * scaleY, bx: map.bx * scaleX, by: map.by * scaleY }
    forEachTrackedPoint((point) => {
      point.x *= scaleX
      point.y *= scaleY
    })
    // Narrowed band edges are x in the same 0–1 space: without this a wider window (or display scale) stretched every
    // band away from its ink, and the next save kept the stretched edges. Edges at 0 or 1 stay on the sheet's edge.
    if (scaleX !== 1 && keepSectionEdgesOnPage(sectionsRef.current, { prev: scaleX, next: 1, pad: 0 })) setSections([...sectionsRef.current])
    const scalePose = <T extends DraftingPose>(pose: T | null): T | null => (
      pose ? mapDraftingPoints(pose, (x, y) => ({ x: x * scaleX, y: y * scaleY })) : pose
    )
    if (rulerPoseRef.current) {
      const next = scalePose(rulerPoseRef.current)
      rulerPoseRef.current = next
      setRulerPose(next)
    }
    if (setSquarePoseRef.current) {
      const next = scalePose(setSquarePoseRef.current)
      setSquarePoseRef.current = next
      setSetSquarePose(next)
    }
    if (compassPoseRef.current) {
      const next = scalePose(compassPoseRef.current)
      compassPoseRef.current = next
      setCompassPose(next)
    }
    setSelectionRect((current) => current ? {
      x: current.x * scaleX,
      y: current.y * scaleY,
      width: current.width * scaleX,
      height: current.height * scaleY,
    } : current)
  }, [forEachTrackedPoint])

  /**
   * PDF notes: ink belongs to the page it was written on, not to a sheet pixel. The sheet is as wide as the
   * editor and the page column is centred in it, so a wider window, a narrower one (down to the saved sheet) or
   * another content width moves and resizes the pages under the ink. This compares the page layout the ink is in
   * (`pdfSheetFrameRef`, or the one a loaded page was saved with) with the one laid out now and moves every tracked
   * mark along with its page. It changes the view only: nothing is saved for it, and a later save writes the new
   * layout as `pdfLayout` together with the moved ink.
   */
  const reanchorPdfInk = useCallback(() => {
    if (!inline || exportingCanvasRef.current || restoringCanvasRef.current) return false
    if (activeStrokeRef.current || inkHydratingRef.current || inkLoadFailedRef.current || pendingGrowRemapRef.current) return false
    const paper = resolvePaperElement()
    if (!paper?.classList.contains('is-pdf-note')) return false
    // Strokes are 0–1 of the painted box; a sheet that changed size since is caught up first (catchUpPaintedLayout).
    const sheetW = paintedLayoutRef.current.w
    const sheetH = paintedLayoutRef.current.h
    if (!(sheetW > 1) || !(sheetH > 1) || Math.abs(sheetW - paper.offsetWidth) > 1 || Math.abs(sheetH - paper.offsetHeight) > 1) return false
    const measured = measurePdfSheetFrame(paper)
    if (!measured) return false
    const saved = pdfSavedInkRef.current
    pdfSavedInkRef.current = null
    const from = saved
      ? savedPdfSheetFrame({ ...saved, current: measured.frame, ratios: measured.ratios() })
      : pdfSheetFrameRef.current
    pdfSheetFrameRef.current = measured.frame
    if (!from || samePdfSheetFrame(from, measured.frame)) return false
    const map = pdfSheetMap(from, measured.frame, measured.ratios())
    const scale = pdfSheetScale(from, measured.frame)
    const moveX = (x: number) => map(x * sheetW, 0)[0] / sheetW
    forEachTrackedPoint((point) => {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return
      const [x, y] = map(point.x * sheetW, point.y * sheetH)
      point.x = x / sheetW
      point.y = y / sheetH
    })
    if (Math.abs(scale - 1) > 1e-6) {
      // The pen width follows the page, like the writing does.
      forEachTrackedStroke((stroke) => {
        if (typeof stroke.baseWidth === 'number') stroke.baseWidth *= scale
        if (typeof stroke.figureLineWidth === 'number') stroke.figureLineWidth *= scale
      })
    }
    // Bands keep their left and right edge on the page; ink parked in a collapsed one is in px of its own box.
    const moveSections = (sections: readonly InkSection<InkStroke>[]) => {
      for (const section of sections) {
        // An edge on the sheet's edge (left 0, right 1) stays there; a narrowed one keeps its page position. `width`
        // is the band's right edge (not its span): treating it as a span moved the right edge by `left` on every reanchor.
        if (section.left !== 0 || section.width !== 1) {
          const fitted = fitSectionRight(
            section.left === 0 ? 0 : Math.min(1, Math.max(0, moveX(section.left))),
            section.width === 1 ? 1 : Math.min(1, Math.max(0, moveX(section.width))),
          )
          section.left = fitted.left
          section.width = fitted.width
        }
        const hidden = section.hidden
        if (!hidden) continue
        for (const stroke of hidden.strokes) {
          for (const point of stroke.points) point.x = map(point.x * hidden.widthPx, 0)[0] / hidden.widthPx
          if (Math.abs(scale - 1) > 1e-6 && typeof stroke.baseWidth === 'number') stroke.baseWidth *= scale
        }
        hidden.heightPx *= scale
        moveSections(hidden.sections)
      }
    }
    moveSections(sectionsRef.current)
    if (sectionsRef.current.length) setSections([...sectionsRef.current])
    const movePose = <T extends DraftingPose>(pose: T | null): T | null => {
      if (!pose) return pose
      return mapDraftingPoints(pose, (px, py) => {
        const [x, y] = map(px * sheetW, py * sheetH)
        return { x: x / sheetW, y: y / sheetH }
      })
    }
    if (rulerPoseRef.current) {
      const next = movePose(rulerPoseRef.current)
      rulerPoseRef.current = next
      setRulerPose(next)
    }
    if (setSquarePoseRef.current) {
      const next = movePose(setSquarePoseRef.current)
      setSquarePoseRef.current = next
      setSetSquarePose(next)
    }
    if (compassPoseRef.current) {
      const next = movePose(compassPoseRef.current)
      compassPoseRef.current = next
      setCompassPose(next)
    }
    setSelectionRect((current) => {
      if (!current) return current
      const [x0, y0] = map(current.x * sheetW, current.y * sheetH)
      const [x1, y1] = map((current.x + current.width) * sheetW, (current.y + current.height) * sheetH)
      return { x: x0 / sheetW, y: y0 / sheetH, width: (x1 - x0) / sheetW, height: (y1 - y0) / sheetH }
    })
    exportCacheRef.current = null
    canvasQualityKeyRef.current = ''
    committedCanvasDirtyRef.current = true
    activeRenderedPointCountRef.current = 0
    return true
  }, [forEachTrackedPoint, forEachTrackedStroke, inline, resolvePaperElement])
  reanchorPdfInkRef.current = reanchorPdfInk

  /**
   * The loaded page of a PDF note goes to where the pages lie now before anything new is on it. Moved later, it took a stroke
   * drawn meanwhile along: half the difference of the two sheet widths to the side.
   */
  const settleLoadedPdfInkRef = useRef(() => {})
  settleLoadedPdfInkRef.current = () => {
    if (!pdfSavedInkRef.current || activeStrokeRef.current) return
    catchUpPaintedLayoutRef.current()
    if (reanchorPdfInk()) scheduleRedraw()
  }

  /** Strokes of another save of this PDF page (a sync pull), moved from that save's page layout onto this board's. */
  movePdfInkIntoFrameRef.current = (documentJson, strokes) => {
    const frame = pdfSheetFrameRef.current
    const paper = resolvePaperElement()
    if (!frame || pdfSavedInkRef.current || !paper?.classList.contains('is-pdf-note')) return false
    const sheetW = paintedLayoutRef.current.w
    const sheetH = paintedLayoutRef.current.h
    const measured = measurePdfSheetFrame(paper)
    if (!measured || !(sheetW > 1) || !(sheetH > 1)) return false
    let raw: Partial<DrawingDocument>
    try {
      raw = JSON.parse(documentJson) as Partial<DrawingDocument>
    } catch {
      return false
    }
    const savedW = typeof raw.sourceWidth === 'number' && raw.sourceWidth > 0 ? raw.sourceWidth : sheetW
    const savedH = typeof raw.sourceHeight === 'number' && raw.sourceHeight > 0 ? raw.sourceHeight : sheetH
    const ratios = measured.ratios()
    const from = savedPdfSheetFrame({ sourceWidth: savedW, sourceHeight: savedH, ink: raw, current: frame, ratios })
    const map = pdfSheetMap(from, frame, ratios)
    const scale = pdfSheetScale(from, frame)
    for (const stroke of strokes) {
      for (const point of stroke.points) {
        const [x, y] = map(point.x * savedW, point.y * savedH)
        point.x = x / sheetW
        point.y = y / sheetH
      }
      if (Math.abs(scale - 1) > 1e-6 && typeof stroke.baseWidth === 'number') stroke.baseWidth *= scale
    }
    return true
  }

  // Live co-editing: the page box this board's strokes are 0–1 of, not rounded like the one of a file.
  livePageFrameRef.current = () => {
    const frame = {
      w: paintedStayExtent(sourceWidthRef.current, paintedLayoutRef.current.w),
      h: paintedStayExtent(sourceHeightRef.current, paintedLayoutRef.current.h),
      ox: sourceOriginXRef.current,
      oy: sourceOriginYRef.current,
    }
    if (!resolvePaperElement()?.classList.contains('is-pdf-note')) return frame
    const saved = pdfSavedInkRef.current
    return pdfFrame(frame, saved ? pdfSheetLayoutOf(saved.ink) : pdfSheetFrameRef.current && pdfSheetLayoutRecord(pdfSheetFrameRef.current, frame.w))
  }
  moveLiveInkRef.current = (stroke, from) => {
    if (!from.pdf) return false
    const [column, top, gap, border] = from.pdf
    return movePdfInkIntoFrameRef.current(JSON.stringify({ sourceWidth: from.w, sourceHeight: from.h, pdfLayout: { column, top, gap, border } }), [stroke])
  }
  fitLivePageRef.current = () => {
    const here = livePageFrameRef.current()
    if (!here) return false
    const wide = pageAround(here, strokesRef.current)
    if (wide === here) return false
    const padX = here.pdf ? 0 : wide.ox - here.ox
    const paper = resolvePaperElement()
    // A placed picture that could not follow keeps the paper: ink of the other page past the left edge stays in the note.
    const room = padX <= 0 || !paper || sheetMayGrowLeft(paper, padX) ? padX : 0
    return setPageExtent(wide.h, wide.w - (padX - room), room, wide.oy - here.oy)
  }

  // 0–1 ink follows the painted sheet: when the sheet grew (a text line, a
  // viewport minimum) the strokes are rescaled so every mark keeps its paper
  // pixel. A keyboard line pins one write step of sheet before that scale,
  // so the next lines do not resize — and do not rescale — until the room
  // is full. Returns whether a rescale happened; the caller repaints.
  const catchUpPaintedLayout = useCallback(() => {
    if (restoringCanvasRef.current) return false
    const paper = resolvePaperElement()
    if (!paper) return false
    // A PDF whose pages are still being sized is not the sheet the ink was written on: rescaling to it
    // moved every stroke (and the next save kept that), so the sheet is only adopted once it is final.
    if (!paperPagesSized(paper)) return false
    let nextW = paper.offsetWidth
    let nextH = paper.offsetHeight
    // The tablet stores a page of 2390.8 px, the sheet is painted 2391 px. Read as fractions of the painted sheet, every
    // reopening moved all ink by that rest: the ink takes the painted size once, and keeps its paper pixel.
    if (!pendingGrowRemapRef.current && !activeStrokeRef.current && !inkHydratingRef.current && !inkLoadPendingRef.current && !inkLoadFailedRef.current) {
      const whole = (source: number, painted: number) => (Number.isInteger(source) || Math.abs(source - painted) >= 1 ? source : painted)
      const page = { w: whole(sourceWidthRef.current, nextW), h: whole(sourceHeightRef.current, nextH) }
      if (page.w !== sourceWidthRef.current || page.h !== sourceHeightRef.current) {
        scaleNormalizedSpace(sourceWidthRef.current / page.w, sourceHeightRef.current / page.h)
        paintedLayoutRef.current = {
          w: page.w === sourceWidthRef.current ? paintedLayoutRef.current.w : page.w,
          h: page.h === sourceHeightRef.current ? paintedLayoutRef.current.h : page.h,
        }
        sourceWidthRef.current = page.w
        sourceHeightRef.current = page.h
        setSourceWidth(page.w)
        setSourceHeight(page.h)
        committedCanvasDirtyRef.current = true
      }
    }
    const prevW = paintedLayoutRef.current.w
    const prevH = paintedLayoutRef.current.h
    if (nextW === prevW && nextH === prevH && !pendingGrowRemapRef.current) return false
    const sourceW = sourceWidthRef.current
    const sourceH = sourceHeightRef.current
    const pending = pendingGrowRemapRef.current
    const measuredW = nextW
    const measuredH = nextH
    const room = textTypingRoomHeight({
      paintedHeight: nextH,
      sourceHeight: sourceH,
      paintedWidth: nextW,
      prevLayoutHeight: prevH,
      prevLayoutWidth: prevW,
      keyboard: inline && !inputActive,
      activeStroke: activeStrokeRef.current !== null,
      pendingGrow: pending !== null,
      pdfOrWorksheet: paper.classList.contains('is-pdf-note') || paper.classList.contains('has-worksheet'),
    })
    let pinnedRoom = false
    if (room !== null) {
      applyInkExtentStylesRef.current(room, sourceW)
      const grownW = paper.offsetWidth
      const grownH = paper.offsetHeight
      if (grownH > measuredH + 1) {
        nextW = grownW
        nextH = grownH
        pinnedRoom = true
      } else {
        applyInkExtentStylesRef.current(sourceH, sourceW)
      }
    }
    const resolved = pending
      ? resolvePaintedLayoutGrow({
        pending,
        prevLayoutW: prevW,
        prevLayoutH: prevH,
        nextLayoutW: nextW,
        nextLayoutH: nextH,
        sourceW,
        sourceH,
      })
      : null
    const adopted = pending
      ? {
        ...inkPageForLayoutScale({
          sourceW,
          sourceH,
          nextLayoutW: nextW,
          nextLayoutH: nextH,
          scaleX: resolved?.scaleX ?? 1,
          scaleY: resolved?.scaleY ?? 1,
        }),
        scaleX: resolved?.scaleX ?? 1,
        scaleY: resolved?.scaleY ?? 1,
        apply: resolved?.apply ?? false,
      }
      : adoptPaintedInkPage({
        sourceW,
        sourceH,
        prevLayoutW: prevW,
        prevLayoutH: prevH,
        nextLayoutW: nextW,
        nextLayoutH: nextH,
      })
    if (resolved?.discard) pendingGrowRemapRef.current = null
    else if (resolved) pendingGrowRemapRef.current = resolved.pending
    if (!adopted.apply) {
      // The pin made the sheet taller, but this box is not a rescale. Put the
      // page height back so ink stays in the space it was saved in.
      if (pinnedRoom) {
        applyInkExtentStylesRef.current(sourceH, sourceW)
        paintedLayoutRef.current = { w: paper.offsetWidth, h: paper.offsetHeight }
      } else {
        paintedLayoutRef.current = { w: measuredW, h: measuredH }
      }
      // The ink was not rescaled, so the same fractions lie elsewhere on a sheet of another height (a document below the
      // text makes it lower). The bitmap does not know that: painted before, it showed the ink at its old height for good.
      if (paintedLayoutRef.current.h !== prevH) committedCanvasDirtyRef.current = true
      return false
    }
    paintedLayoutRef.current = { w: nextW, h: nextH }
    scaleNormalizedSpace(adopted.scaleX, adopted.scaleY)
    // Scaled 0–1 coordinates belong to the grown sheet. The eraser multiplies
    // by the page size; keeping the saved page pulls distant marks into one disk.
    if (adopted.pageWidth !== sourceW || adopted.pageHeight !== sourceH) {
      sourceWidthRef.current = adopted.pageWidth
      sourceHeightRef.current = adopted.pageHeight
      setSourceWidth(adopted.pageWidth)
      setSourceHeight(adopted.pageHeight)
      // The sheet holds the page from now on, not one render later: when the window or the sidebar made it narrower in
      // between, a PDF's page height was reckoned from the narrow sheet and all ink was stretched down the pages.
      applyInkExtentStylesRef.current(adopted.pageHeight, adopted.pageWidth)
    }
    canvasQualityKeyRef.current = ''
    committedCanvasDirtyRef.current = true
    scheduleSettleRepaintRef.current()
    return true
  }, [inline, inputActive, resolvePaperElement, scaleNormalizedSpace])
  catchUpPaintedLayoutRef.current = catchUpPaintedLayout

  const flushPaintedLayoutGrow = useCallback(() => {
    if (!catchUpPaintedLayout()) return false
    activeRenderedPointCountRef.current = 0
    wipeLiveInk()
    redraw(true)
    return true
  }, [catchUpPaintedLayout, redraw, wipeLiveInk])

  useEffect(() => {
    mountedRef.current = true
    const scheduleMeasure = () => {
      if (activeStrokeRef.current) {
        resizeDirtyRef.current = true
        return
      }
      if (resizeDebounceRef.current !== null) window.clearTimeout(resizeDebounceRef.current)
      const measure = () => {
        resizeDebounceRef.current = null
        flushPaintedLayoutGrow()
        settleBlankSheetRef.current()
        // Viewport size changes the slice height; the plan only changes the
        // slice when needed, and the redraw below paints it in the same task.
        planInkWindowNow()
        redraw(true)
      }
      // The sheet has its new size already, so a lasso drag or the eraser cannot keep it waiting: its points would be read
      // on the new sheet and the ink on the old one. It lets go, and the ink follows in this frame.
      const sheet = resolvePaperElement()
      if (sheet && (sheet.offsetWidth !== paintedLayoutRef.current.w || sheet.offsetHeight !== paintedLayoutRef.current.h) && gestureHoldsPageRef.current()) {
        letGoOfPageRef.current()
        measure()
        return
      }
      resizeDebounceRef.current = window.setTimeout(measure, 90)
    }
    const observer = new ResizeObserver(scheduleMeasure)
    if (surfaceRef.current) observer.observe(surfaceRef.current)
    if (surfaceRef.current?.parentElement) observer.observe(surfaceRef.current.parentElement)
    // A PDF's sheet becomes final when its page boxes are (paperPagesSized), which need not change its size.
    const sizedPaper = resolvePaperElement()
    let pagesSized = paperPagesSized(sizedPaper)
    const sizedObserver = sizedPaper ? new MutationObserver(() => {
      const now = paperPagesSized(sizedPaper)
      if (now && !pagesSized) scheduleMeasure()
      pagesSized = now
    }) : null
    if (sizedPaper) sizedObserver?.observe(sizedPaper, { attributes: true, attributeFilter: ['class'] })
    const scroller = resolvePaperElement()?.closest('.unified-note-view') as HTMLElement | null
    // The slice follows every scroll frame. The canvases scroll with the
    // sheet, so ink inside the slice never moves; a move only re-slices
    // (bitmap copy + one band) once the visible sheet reaches the guard zone.
    // While a zoom gesture is moving, every step scrolls the sheet to keep the
    // point under the cursor still. Those scrolls must not re-slice and
    // re-rasterise the ink per step (a full repaint of every stroke into a
    // zoom-sized bitmap); the settle after the gesture does it once.
    const sliceFollowsScroll = () => (
      viewportRasterRef.current !== null
      || inkWindowLayoutRef.current !== null
      || liveWindowLayoutRef.current !== null
      || Math.abs(viewRotationRef.current) % 360 > 0.01
    )
    const followScroll = () => {
      if (!sliceFollowsScroll()) return
      if (inkScrollFrameRef.current !== null) return
      inkScrollFrameRef.current = window.requestAnimationFrame(() => {
        inkScrollFrameRef.current = null
        if (zoomInFlight()) {
          // No re-slice per step, but a pan inside a pinch must not leave the
          // painted rows either.
          coverZoomPreviewRef.current(paperView?.liveZoom() ?? viewZoomRef.current)
          return
        }
        syncInkWindow()
      })
    }
    const settleInkWindow = () => {
      if (!sliceFollowsScroll()) return
      followScroll()
      if (inkWindowIdleRef.current !== null) window.clearTimeout(inkWindowIdleRef.current)
      inkWindowIdleRef.current = window.setTimeout(() => {
        inkWindowIdleRef.current = null
        if (zoomInFlight()) return
        syncInkWindow()
      }, INK_WINDOW_IDLE_MS)
    }
    const onScrollEnd = () => {
      if (inkWindowIdleRef.current !== null) window.clearTimeout(inkWindowIdleRef.current)
      inkWindowIdleRef.current = null
      if (zoomInFlight()) return
      syncInkWindow()
    }
    scroller?.addEventListener('scroll', settleInkWindow, { passive: true })
    scroller?.addEventListener('scrollend', onScrollEnd, { passive: true })
    planInkWindowNow()
    redraw(true)
    return () => {
      mountedRef.current = false
      observer.disconnect()
      sizedObserver?.disconnect()
      scroller?.removeEventListener('scroll', settleInkWindow)
      scroller?.removeEventListener('scrollend', onScrollEnd)
      if (inkWindowIdleRef.current !== null) {
        window.clearTimeout(inkWindowIdleRef.current)
        inkWindowIdleRef.current = null
      }
      if (inkScrollFrameRef.current !== null) {
        cancelAnimationFrame(inkScrollFrameRef.current)
        inkScrollFrameRef.current = null
      }
      if (resizeDebounceRef.current !== null) {
        window.clearTimeout(resizeDebounceRef.current)
        resizeDebounceRef.current = null
      }
      // This cleanup also runs when `redraw` changes identity (every page
      // grow), not only on unmount. scheduleRedraw() treats a non-null handle
      // as "frame pending", so a cancelled-but-kept id disabled every later
      // scheduled redraw: the ink window moved on scroll while the committed
      // bitmap stayed stale, and the ink only snapped back on an erase.
      if (drawFrameRef.current !== null) {
        cancelAnimationFrame(drawFrameRef.current)
        drawFrameRef.current = null
      }
      if (visualGrowFrameRef.current !== null) {
        cancelAnimationFrame(visualGrowFrameRef.current)
        visualGrowFrameRef.current = null
      }
    }
  }, [flushPaintedLayoutGrow, paperView, planInkWindowNow, redraw, resolvePaperElement, syncInkWindow, zoomInFlight])

  const applyInkExtentStyles = useCallback((height: number, width: number = sourceWidthRef.current) => {
    const paper = resolvePaperElement()
    if (!paper) return
    // The width first: the height ratio read off the sheet of the old width was corrected one render later, and when that render
    // ran in a resize observer, the sheet changed once more in the same frame ("ResizeObserver loop").
    const widthExtent = inkWidthExtentFactor(Math.max(SOURCE_WIDTH, width))
    paper.style.setProperty('--ink-width-extent', String(widthExtent))
    paper.style.setProperty('--ink-page-width', `${Math.max(1, Math.round(width))}px`)
    paper.classList.add(HAS_INK_EXTENT_CLASS)
    paper.classList.toggle(INK_WIDTH_ANCHOR_CLASS, inkWidthNeedsAnchor(widthExtent))
    const styles = inkExtentStyleValues(height, Math.max(SOURCE_WIDTH, width), Math.max(1, paper.clientWidth))
    paper.style.setProperty('--ink-extent-ratio', String(styles.extentRatio))
    paper.style.setProperty('--ink-page-height', `${Math.max(1, Math.round(height))}px`)
    if (strokesRef.current.length || sectionsRef.current.length || activeStrokeRef.current) inkHeldRef.current = true
    holdInkSheet(paper, inkHeldRef.current ? height : null)
    const origin = textOriginCssPx(sourceOriginXRef.current, sourceOriginYRef.current)
    paper.style.setProperty('--text-origin-x', origin.x)
    paper.style.setProperty('--text-origin-y', origin.y)
    const plane = paper.closest('.paper-sheet-plane') as HTMLElement | null
    plane?.style.setProperty('--paper-scroll-room', `${SCROLL_ROOM}px`)
    plane?.style.setProperty('--text-origin-x', origin.x)
    plane?.style.setProperty('--text-origin-y', origin.y)
    const ruling = plane?.querySelector('.paper-ruling') as HTMLElement | null
    const planeBox = {
      x: 0,
      y: 0,
      width: Math.max(1, plane?.offsetWidth || paper.offsetWidth || 1),
      height: Math.max(1, plane?.offsetHeight || paper.offsetHeight || 1),
    }
    const tileOrigin = paperRulingTileOrigin(planeBox, {
      x: sourceOriginXRef.current,
      y: sourceOriginYRef.current,
    })
    const rulingPos = paperRulingBackgroundPosition(tileOrigin, planeBox)
    const rulingCss = textOriginCssPx(rulingPos.x, rulingPos.y)
    ruling?.style.setProperty('background-position', `${rulingCss.x} ${rulingCss.y}`)
    inkExtentPaperRef.current = paper
  }, [resolvePaperElement])
  applyInkExtentStylesRef.current = applyInkExtentStyles

  useEffect(() => () => {
    clearInkExtentStyles(inkExtentPaperRef.current)
    inkExtentPaperRef.current = null
  }, [])

  const commitPendingGrowRemap = useCallback((layoutW: number, layoutH: number) => {
    const flushed = pendingGrowScale(pendingGrowRemapRef.current, layoutW, layoutH)
    if (flushed.discard) {
      pendingGrowRemapRef.current = null
      return false
    }
    if (!flushed.ready) return false
    pendingGrowRemapRef.current = flushed.remaining
    scaleNormalizedSpace(flushed.scaleX, flushed.scaleY)
    canvasQualityKeyRef.current = ''
    committedCanvasDirtyRef.current = true
    activeRenderedPointCountRef.current = 0
    wipeLiveInk()
    redraw(true)
    return true
  }, [redraw, scaleNormalizedSpace, wipeLiveInk])
  commitPendingGrowRemapRef.current = commitPendingGrowRemap

  /**
   * Resize the writable page without shifting existing ink or typed text.
   * One stay-put step: new origin pad is the only paper-coord change, and the
   * camera pans by that same pad here. Nested editor layers are sealed so they
   * cannot keep an independent scroll offset.
   */
  const setPageExtent = useCallback((targetHeight: number, targetWidth: number, padX = 0, padY = 0) => {
    if (restoringCanvasRef.current) return false
    const prevH = sourceHeightRef.current
    const prevW = sourceWidthRef.current
    const haveX = sourceOriginXRef.current
    const haveY = sourceOriginYRef.current
    const addX = Math.max(0, Math.round(padX))
    const addY = Math.max(0, Math.round(padY))
    const heightCap = resolvePaperElement()?.classList.contains('is-pdf-note') ? PDF_SHEET_CAP_HEIGHT : MAX_SOURCE_HEIGHT
    const nextH = Math.min(heightCap, Math.max(WRITE_SLACK_HEIGHT, Math.round(targetHeight)))
    const nextW = Math.min(MAX_SOURCE_WIDTH, Math.max(SOURCE_WIDTH, Math.round(targetWidth)))
    if (nextH === prevH && nextW === prevW && addX === 0 && addY === 0) return false
    const paper = resolvePaperElement()
    // Text boxes and note links are laid out on the sheet as painted
    // (NoteTextFieldLayer, NoteLinkLayer), not on the ink's saved page.
    const placedBefore = paper ? { width: paper.offsetWidth, height: paper.offsetHeight } : null
    const scroller = paper?.closest('.unified-note-view') as HTMLElement | null
    const originCamera = { x: scroller?.scrollLeft ?? 0, y: scroller?.scrollTop ?? 0 }
    const scrollerBox = scroller
      ? {
        left: scroller.getBoundingClientRect().left,
        top: scroller.getBoundingClientRect().top,
        scrollLeft: originCamera.x,
        scrollTop: originCamera.y,
      }
      : null
    const beforeOrigin = paper && scrollerBox
      ? paperScrollBoundsFromVisualRect(paper.getBoundingClientRect(), scrollerBox)
      : { minX: 0, minY: 0, maxX: 0, maxY: 0 }
    lockPaperViewportEditorScroll(scroller)
    const prevPaintW = writePageStayExtent(prevW, paintedLayoutRef.current.w)
    const prevPaintH = writePageStayExtent(prevH, paintedLayoutRef.current.h)
    sourceOriginXRef.current = haveX + addX
    sourceOriginYRef.current = haveY + addY
    sourceHeightRef.current = nextH
    sourceWidthRef.current = nextW
    setSourceHeight(nextH)
    setSourceWidth(nextW)
    applyInkExtentStyles(nextH, nextW)
    void paper?.offsetWidth
    void paper?.offsetHeight
    const nextPaintW = writePageStayExtent(nextW, paper?.offsetWidth ?? 0)
    const nextPaintH = writePageStayExtent(nextH, paper?.offsetHeight ?? 0)
    // The ink becomes 0–1 of the sheet as painted. A page made shorter than its text and documents must not stay below
    // that sheet: once the text folded, the sheet shrank to the page and every stroke was drawn and saved too high.
    if (nextH < prevH && nextPaintH > nextH) {
      sourceHeightRef.current = nextPaintH
      setSourceHeight(nextPaintH)
      applyInkExtentStyles(nextPaintH, nextW)
    }
    // keepMarkOnPage returns the value itself on an axis whose extent and
    // origin stay; a bottom grow then leaves x alone instead of calling into
    // the page module twice per sample.
    const moveX = addX !== 0 || nextPaintW !== prevPaintW
    const moveY = addY !== 0 || nextPaintH !== prevPaintH
    // Per-point remap in JS, bit-identical to the wasm keepMarkOnPage (an
    // axis it leaves alone has no mapper): one call per sample was 30 ms of
    // a first pen-down on a 1,000-stroke page.
    // Per-point remap inline, bit-identical to the wasm keepMarkOnPage (an
    // axis it leaves alone has no remap): one wasm call per sample was about
    // 30 ms of a first pen-down near the edge of a 1,000-stroke page.
    const remapX = moveX ? keepMarkOnPageAxis(prevPaintW, nextPaintW, addX) : null
    const remapY = moveY ? keepMarkOnPageAxis(prevPaintH, nextPaintH, addY) : null
    if (remapX || remapY) {
      for (const box of stepInkRef.current.values()) { box.w *= nextPaintW / prevPaintW; box.h *= nextPaintH / prevPaintH }
      const xPrev = remapX?.prev ?? 1
      const xNext = remapX?.next ?? 1
      const xPad = remapX?.pad ?? 0
      const yPrev = remapY?.prev ?? 1
      const yNext = remapY?.next ?? 1
      const yPad = remapY?.pad ?? 0
      const doX = Boolean(remapX)
      const doY = Boolean(remapY)
      // The same remap, kept as one running map: strokes that arrive in the frame of an older page are put through it.
      const map = frameScaleRef.current
      frameScaleRef.current = {
        x: doX ? map.x * xPrev / xNext : map.x,
        y: doY ? map.y * yPrev / yNext : map.y,
        bx: doX ? (map.bx * xPrev + xPad) / xNext : map.bx,
        by: doY ? (map.by * yPrev + yPad) / yNext : map.by,
      }
      forEachTrackedPoint((point) => {
        const { x, y } = point
        if (doX && Number.isFinite(x)) point.x = (x * xPrev + xPad) / xNext
        if (doY && Number.isFinite(y)) point.y = (y * yPrev + yPad) / yNext
      })
    }
    // Ink of a collapsed section is 0–1 of the sheet it was folded on: a left pad moves it with the paper too.
    if (addX > 0) keepHiddenSectionInkOnPage(sectionsRef.current, addX)
    // The bands' left and right edges are x fractions of the sheet too: they follow the same remap as the ink.
    if (remapX && keepSectionEdgesOnPage(sectionsRef.current, remapX)) setSections([...sectionsRef.current])
    const remapPose = <T extends DraftingPose>(pose: T | null): T | null => {
      if (!pose) return pose
      return mapDraftingPoints(pose, (x, y) => ({
        x: keepMarkOnPage(x, prevPaintW, nextPaintW, addX),
        y: keepMarkOnPage(y, prevPaintH, nextPaintH, addY),
      }))
    }
    if (rulerPoseRef.current) {
      const next = remapPose(rulerPoseRef.current)
      rulerPoseRef.current = next
      setRulerPose(next)
    }
    if (setSquarePoseRef.current) {
      const next = remapPose(setSquarePoseRef.current)
      setSquarePoseRef.current = next
      setSetSquarePose(next)
    }
    if (compassPoseRef.current) {
      const next = remapPose(compassPoseRef.current)
      compassPoseRef.current = next
      setCompassPose(next)
    }
    // Remap them by how that sheet changed. Opening a saved page in a pane
    // wider than it was saved in grows the page into the sheet that is
    // already on screen: the sheet keeps its size, so the boxes keep theirs.
    // Remapping them from the saved page instead pulled every box left and
    // narrowed it (its text rewrapped) a moment after the note appeared, and
    // the shrunken boxes were saved, so the next open shrank them again.
    const placedAfter = paper ? { width: paper.offsetWidth, height: paper.offsetHeight } : null
    const placedFrom = placedBefore && placedBefore.width > 1 && placedBefore.height > 1
      ? placedBefore
      : { width: prevPaintW, height: prevPaintH }
    const placedTo = placedAfter && placedAfter.width > 1 && placedAfter.height > 1
      ? { ...placedAfter, padX: addX, padY: addY }
      : { width: nextPaintW, height: nextPaintH, padX: addX, padY: addY }
    // Only a page that holds this note's ink moves them. The first layout
    // pass grows a still-empty or still-loading page to the sheet; remapping
    // then measured the boxes against a sheet without the note's page and
    // saved that, so every open moved them again.
    // On a PDF the boxes and links sit on their page (fractions of the page box), never on the sheet.
    const placedFollowInk = !paper?.classList.contains('is-pdf-note') && !inkLoadBlocksSave() && (
      activeStrokeRef.current !== null || strokesRef.current.length > 0 || sectionsRef.current.length > 0
    )
    // Opening a note is no change to it: what this grow moves is kept on screen until the first real one.
    const held = openingFitRef.current && !dirtyRef.current
      ? {
        savePage: () => { setDirty(true); bumpRevision() },
        placeFields: (fields: readonly NoteTextField[]) => placedFollowInk ? noteTextFieldsAfterOriginGrow(fields, placedFrom, placedTo) : fields,
        placeLinks: (links: readonly NoteLinkRecord[]) => placedFollowInk ? noteLinksAfterOriginGrow(links, placedFrom, placedTo) : links,
      }
      : undefined
    if (held) viewGrownRef.current = true
    const remappedLinks = placedFollowInk ? noteLinksAfterOriginGrow(noteLinksRef.current, placedFrom, placedTo) : noteLinksRef.current
    if (remappedLinks !== noteLinksRef.current || held) {
      noteLinksRef.current = remappedLinks
      onNoteLinksExtentRef.current?.(remappedLinks, held, { width: sourceWidthRef.current, height: sourceHeightRef.current })
    }
    if (placedFollowInk && !exportingCanvasRef.current) onBoxStepsExtentRef.current?.((fields) => noteTextFieldsAfterOriginGrow(fields, placedFrom, placedTo), Boolean(held))
    const remappedFields = placedFollowInk ? noteTextFieldsAfterOriginGrow(textFieldsRef.current, placedFrom, placedTo) : textFieldsRef.current
    if (remappedFields !== textFieldsRef.current || held) {
      textFieldsRef.current = remappedFields
      onTextFieldsExtentRef.current?.(remappedFields, held, { width: sourceWidthRef.current, height: sourceHeightRef.current })
    }
    // Placed pictures (WorksheetLayer) keep their paper pixel the same way.
    if (placedFollowInk && paper) paper.dispatchEvent(new CustomEvent(SHEET_ORIGIN_GROW_EVENT, { detail: { padX: addX, padY: addY } }))
    const afterBox = scroller
      ? {
        left: scroller.getBoundingClientRect().left,
        top: scroller.getBoundingClientRect().top,
        scrollLeft: scroller.scrollLeft,
        scrollTop: scroller.scrollTop,
      }
      : null
    const afterOrigin = paper && afterBox
      ? paperScrollBoundsFromVisualRect(paper.getBoundingClientRect(), afterBox)
      : beforeOrigin
    const shift = paperSheetLayoutShift(
      { x: beforeOrigin.minX, y: beforeOrigin.minY },
      { x: afterOrigin.minX, y: afterOrigin.minY },
    )
    liveWriteStayPut({
      paperX: 0,
      paperY: 0,
      camX: originCamera.x,
      camY: originCamera.y,
      width: prevW,
      height: prevH,
      originX: haveX,
      originY: haveY,
      editorX: 0,
      editorY: 0,
    }, {
      grown: { width: nextW, height: nextH, padX: addX, padY: addY },
      painted: { width: paper?.offsetWidth ?? 0, height: paper?.offsetHeight ?? 0 },
      sheetShift: shift,
    })
    const stayScroll = scrollForZoomedOriginPad(
      originCamera,
      { x: addX, y: addY },
      shift,
      readUsedSheetZoom(paper),
    )
    pinPaperViewportAfterExtentGrow(scroller, stayScroll)
    const surface = surfaceRef.current
    const canvases = [canvasRef.current, committedCanvasRef.current]
    applyVisualGrowCorrection(scroller, stayScroll, { surface, canvases })
    if (visualGrowFrameRef.current !== null) cancelAnimationFrame(visualGrowFrameRef.current)
    visualGrowFrameRef.current = schedulePaperVisualGrowRefresh(
      (callback) => window.requestAnimationFrame(callback),
      scroller,
      stayScroll,
      VISUAL_GROW_REFRESH_FRAMES,
      { surface, canvases },
    ) || null
    paintedLayoutRef.current = { w: nextPaintW, h: nextPaintH }
    exportCacheRef.current = null
    if (!held) setDirty(true)
    // A bottom/right grow keeps every painted row where it is (0–1 ink and
    // the paint height rescale together); only an origin pad moves the ink.
    // The slice is re-planned first so a grow under the pen is covered by
    // the same synchronous redraw that applies the new sheet size.
    const paintedStale = Math.abs(prevPaintW - canvasPixelSizeRef.current.layoutWidth) > 0.5
      || Math.abs(prevPaintH - canvasPixelSizeRef.current.layoutHeight) > 0.5
    // Under the pen, the redraw below may move the held bitmap instead of
    // repainting every stroke in this pointer event (lib/inkGrowRemap).
    const placed = canvasPixelSizeRef.current
    const mapX = moveX ? inkAxisMapOf((value) => keepMarkOnPage(value, prevPaintW, nextPaintW, addX)) : IDENTITY_AXIS
    const mapY = moveY ? inkAxisMapOf((value) => keepMarkOnPage(value, prevPaintH, nextPaintH, addY)) : IDENTITY_AXIS
    growRemapRef.current = activeStrokeRef.current
      && inline
      && !paintedStale
      && !committedCanvasDirtyRef.current
      && committedBitmapRef.current
      && mapX
      && mapY
      && placed.width > 0
      ? { from: { width: placed.width, height: placed.height, virtualHeight: placed.virtualHeight, topPx: placed.topPx }, x: mapX, y: mapY }
      : null
    if (addX > 0 || addY > 0 || paintedStale) {
      committedCanvasDirtyRef.current = true
    }
    planInkWindowNow()
    canvasQualityKeyRef.current = ''
    redraw(true)
    return true
  }, [applyInkExtentStyles, bumpRevision, forEachTrackedPoint, inkLoadBlocksSave, inline, planInkWindowNow, resolvePaperElement, setDirty, redraw])

  /**
   * The 0–1 ink space is the painted sheet (`.unified-paper`), the same box
   * the pen is mapped against. When the sheet is laid out larger than the
   * write page — viewport fill on first paint, a taller text column, a saved
   * page opened in a bigger window — the page grows to the sheet through
   * setPageExtent, so existing ink keeps its paper position instead of being
   * stretched into the new box.
   *
   * Only the sheet is measured. The canvas surface is the sheet plus the
   * camera room on every side (`--paper-scroll-room`); absorbing it grew the
   * page by that room, the sheet followed, and the next measurement grew it
   * again — a runaway grow loop that crashed the overlay on a note switch.
   */
  const absorbPaintedOneCanvas = useCallback(() => {
    if (!inline) return false
    const paper = resolvePaperElement()
    if (!paper) return false
    if (paper.classList.contains('is-pdf-note') || paper.classList.contains('has-worksheet')) return false
    let grew = false
    // applyInkExtentStyles makes the sheet at least the page; a viewport
    // minimum can leave it larger still, so a second pass adopts that box.
    for (let pass = 0; pass < 3; pass += 1) {
      const paintedW = paintedStayExtent(sourceWidthRef.current, paper.offsetWidth)
      const paintedH = paintedStayExtent(sourceHeightRef.current, paper.offsetHeight)
      if (paintedW < 2 || paintedH < 2) break
      if (paintedW <= sourceWidthRef.current + 1 && paintedH <= sourceHeightRef.current + 1) break
      const reserveTypingRoom = !inputActive && !activeStrokeRef.current
      if (!setPageExtent(
        textAbsorbTargetHeight(paintedH, sourceHeightRef.current, reserveTypingRoom),
        Math.max(sourceWidthRef.current, Math.round(paintedW)),
      )) break
      grew = true
    }
    return grew
  }, [inline, inputActive, resolvePaperElement, setPageExtent])

  /** No paper on the left that a placed picture could not follow. A no holds for the rest of the stroke: the look measures. */
  const mayGrowLeft = useCallback((padX: number) => {
    const paper = resolvePaperElement()
    const stroke = activeStrokeRef.current
    if (!paper) return true
    if (stroke && leftRefusedForRef.current === stroke) return false
    const may = sheetMayGrowLeft(paper, padX)
    leftRefusedForRef.current = may ? null : stroke
    return may
  }, [resolvePaperElement])

  /** Grow the write page around the pen. Extra paper for pan moves with the page. */
  const ensureWriteRoom = useCallback((normalizedY?: number, normalizedX?: number) => {
    const paper = resolvePaperElement()
    const prevH = sourceHeightRef.current
    const prevW = sourceWidthRef.current
    const painted = { width: paper?.offsetWidth ?? 0, height: paper?.offsetHeight ?? 0 }
    const prevPaintW = writePageStayExtent(prevW, paintedLayoutRef.current.w || painted.width)
    const prevPaintH = writePageStayExtent(prevH, paintedLayoutRef.current.h || painted.height)
    // The pen point is in the page as laid out now, pads included.
    const grown = growPageAroundLiveMark(
      { width: prevW, height: prevH },
      { x: normalizedX, y: normalizedY },
      { width: writePageStayExtent(prevW, painted.width), height: writePageStayExtent(prevH, painted.height) },
      minEdgeGrowOf(paper, prevH),
      mayGrowLeft,
    )
    if (grown.height > prevH || grown.width > prevW || grown.padX > 0 || grown.padY > 0) {
      if (!setPageExtent(grown.height, grown.width, grown.padX, grown.padY)) return false
      const nextPaintW = writePageStayExtent(grown.width, paper?.offsetWidth ?? 0)
      const nextPaintH = writePageStayExtent(grown.height, paper?.offsetHeight ?? 0)
      return {
        prev: { width: prevPaintW, height: prevPaintH },
        next: { width: nextPaintW, height: nextPaintH, padX: grown.padX, padY: grown.padY },
      }
    }
    return false
  }, [mayGrowLeft, resolvePaperElement, setPageExtent])

  /** `written`: the strokes just drawn. On a PDF only they make room. */
  const fitPageToInk = useCallback((written: readonly InkStroke[] = []) => {
    if (activeStrokeRef.current) return false
    const prevH = sourceHeightRef.current
    const prevW = sourceWidthRef.current
    const onPdf = Boolean(resolvePaperElement()?.classList.contains('is-pdf-note'))
    // Ink beside or below a PDF's pages (written on the tablet) makes no room: the pages stand in the middle of the sheet,
    // so they and that ink moved half of every growth to the side, and each save made the sheet wider again.
    if (onPdf && !written.length) return false
    const box = inkAbsoluteBounds(onPdf ? [...written] : strokesRef.current, prevW, prevH)
    if (openingFitRef.current && box.maxX <= prevW + 0.5 && box.maxY <= prevH + 0.5) return false
    const extent = writeExtentFromContent({ minX: 0, minY: 0, maxX: box.maxX, maxY: box.maxY })
    return setPageExtent(Math.max(prevH, extent.height), Math.max(prevW, extent.width))
  }, [resolvePaperElement, setPageExtent])

  const clearViewTransformTargets = useCallback(() => {
    const surface = surfaceRef.current
    const paper = resolvePaperElement()
    const noteView = paper?.closest('.unified-note-view') as HTMLElement | null
    clearPaperViewFromElements(paper, noteView, surface)
  }, [resolvePaperElement])

  const applyViewTransform = useCallback((zoom: number, rotation: number, pan: { x: number; y: number }) => {
    // Shared PaperView owns the note-sheet transform in inline mode so zoom
    // survives switching between keyboard and pen.
    if (inline && paperView) return
    const surface = surfaceRef.current
    if (!inline) {
      applyPaperViewToElements(surface, null, { zoom, rotation, pan })
      return
    }
    // Inline fallback (no shared PaperView): same CSS-zoom path so text stays sharp.
    const paper = resolvePaperElement()
    const noteView = paper?.closest('.unified-note-view') as HTMLElement | null
    applyPaperViewToElements(paper, noteView, { zoom, rotation, pan })
    if (surface) {
      surface.style.removeProperty('transform')
      surface.style.removeProperty('transform-origin')
      surface.style.removeProperty('zoom')
    }
  }, [inline, paperView, resolvePaperElement])

  const setView = useCallback((next: { zoom?: number; rotation?: number; pan?: { x: number; y: number } }) => {
    if (paperView) {
      paperView.setView(next)
      return
    }
    const zoom = clampViewZoom(next.zoom ?? viewZoomRef.current)
    const rotation = normalizeRotation(next.rotation ?? viewRotationRef.current)
    const pan = next.pan ?? viewPanRef.current
    setViewZoom(zoom)
    setViewRotation(rotation)
    setViewPan(pan)
    viewZoomRef.current = zoom
    viewRotationRef.current = rotation
    viewPanRef.current = pan
    applyViewTransform(zoom, rotation, pan)
  }, [applyViewTransform, paperView])

  // Populated after finishPointer is defined — zoom/rotate must free tablet capture first.
  const forceEndActivePointerRef = useRef<(
    reason?: 'view-gesture' | 'cross-device' | 'watchdog' | 'blur' | 'escape',
    sample?: PointerEvent | ReactPointerEvent<HTMLElement>,
  ) => void>(() => {})

  const zoomBy = useCallback((delta: number, originClient?: { x: number; y: number }) => {
    forceEndActivePointerRef.current('view-gesture')
    if (paperView) {
      paperView.zoomBy(delta, originClient)
      return
    }
    const previous = viewZoomRef.current
    const next = clampViewZoom(previous + delta)
    if (next === previous) return
    const surface = surfaceRef.current
    const paper = resolvePaperElement()
    const scroller = (
      resolvePaperZoomScroller(paper ?? surface)
      ?? (surface?.parentElement instanceof HTMLElement ? surface.parentElement : null)
    )
    const sheet = resolvePaperViewTarget(paper ?? surface, scroller)
    applyPaperZoomStayPut(
      scroller,
      sheet ?? surface,
      { zoom: previous, rotation: viewRotationRef.current, pan: { x: 0, y: 0 } },
      next,
      originClient,
      (view) => setView({ zoom: view.zoom, pan: { x: 0, y: 0 } }),
    )
  }, [paperView, resolvePaperElement, setView])

  const rotateBy = useCallback((delta: number) => {
    forceEndActivePointerRef.current('view-gesture')
    setView({ rotation: viewRotationRef.current + delta })
  }, [setView])

  const resetView = useCallback(() => {
    forceEndActivePointerRef.current('view-gesture')
    setView({ zoom: 1, rotation: 0, pan: { x: 0, y: 0 } })
  }, [setView])

  // Re-rasterize ink at higher backing-store resolution after zoom settles so
  // zoomed handwriting stays sharp instead of a stretched low-res bitmap.
  // The slice is re-planned around the now-visible sheet (a 100% full
  // overlay becomes a 500% slice) and painted by the same redraw.
  const settleZoomedInk = useCallback((repaint = false) => {
    // From here on the bitmap is the committed camera's, also for the redraw
    // after a stroke that is still under the pen.
    const previewZoom = previewRasterZoomRef.current
    previewRasterZoomRef.current = null
    if (activeStrokeRef.current) return
    // A pinch that rested already painted the sharp page for (nearly) the zoom
    // the camera now commits. Planning the slice again at the committed
    // geometry moved it by a few rows and painted all the ink a second time.
    // The bitmap is kept when it is at most 30 % denser, or 3 % thinner, than
    // the camera needs and still holds every visible row with its guard.
    if (!repaint && previewZoom !== null && inline && !viewportRasterRef.current
      && previewZoom >= viewZoomRef.current * 0.97 && previewZoom <= viewZoomRef.current * 1.3) {
      const planned = inkWindowLayoutRef.current
      const paper = resolvePaperElement()
      const scroller = paper?.closest('.unified-note-view') as HTMLElement | null
      const measured = paper && scroller ? measureInkWindow(paper, scroller, viewRotationRef.current) : null
      const shown = committedShownRef.current
      if (planned && paper && measured && shown
        && !inkWindowNeedsMove(planned, measured.visible, INK_WINDOW_GUARD_VIEWPORTS * measured.viewport.height, paper.offsetHeight)
        && inkRowsCoverVisible(shown, measured.visible, paper.offsetHeight)) {
        inkVisibleRef.current = { top: measured.visible.top, bottom: measured.visible.bottom }
        keptRasterZoomRef.current = previewZoom
        return
      }
    }
    keptRasterZoomRef.current = null
    planInkWindowNow(true)
    canvasQualityKeyRef.current = ''
    // The redraw repaints when the bitmap size or its rows per sheet px
    // changed. A page a resting pinch already re-rastered for this zoom, or
    // is still painting for it, is left alone.
    if (repaint) committedCanvasDirtyRef.current = true
    redraw(true)
  }, [inline, planInkWindowNow, redraw, resolvePaperElement])

  /**
   * One preview frame of a pinch or wheel zoom: the sheet is a compositor
   * scale of the committed camera and the ink bitmap scales with it. Keeps
   * every visible row of the sheet painted while the view grows (a zoom out
   * past the slice), and returns whether the slice was re-rastered.
   */
  const coverZoomPreview = useCallback((zoom: number) => {
    if (!inline || activeStrokeRef.current || viewportRasterRef.current) return false
    const planned = inkWindowLayoutRef.current
    // One bitmap holds the whole sheet: nothing can scroll or zoom out of it.
    if (!planned) return false
    const paper = resolvePaperElement()
    const scroller = paper?.closest('.unified-note-view') as HTMLElement | null
    const measured = paper && scroller ? measureInkWindow(paper, scroller, viewRotationRef.current) : null
    if (!paper || !measured) return false
    inkVisibleRef.current = { top: measured.visible.top, bottom: measured.visible.bottom }
    const sheetHeight = paper.offsetHeight
    const needsMove = inkWindowNeedsMove(planned, measured.visible, INK_WINDOW_GUARD_VIEWPORTS * measured.viewport.height, sheetHeight)
    const shown = committedShownRef.current
    const outgrown = Boolean(shown && !inkRowsCoverVisible(shown, measured.visible, sheetHeight))
    if (!needsMove && !outgrown) return false
    // Zooming out, the visible sheet only grows: a slice moved near its edge now would be outgrown again a few frames
    // later and painted a second time at the commit. While the rows on screen are still held, wait for the settle
    // (or for the rows to run out) and plan the slice once at the zoom the gesture ends on.
    if (!outgrown && zoom < viewZoomRef.current - 0.01
      && paper.closest('.paper-sheet-plane')?.classList.contains('is-zoom-gesture')) return false
    if (!paper.closest('.paper-sheet-plane')?.classList.contains('is-zoom-gesture')) {
      // Not a gesture: fold a burst of camera writes, the settle paints once.
      const now = performance.now()
      if (now - looseZoomCoverAtRef.current < ZOOM_COVER_FOLD_MS) return false
      looseZoomCoverAtRef.current = now
    }
    if (needsMove) {
      // The visible sheet reached the edge of the slice: a new slice around
      // it, at the resolution of the zoom on screen.
      previewRasterZoomRef.current = zoom
      planInkWindowNow(true)
      canvasQualityKeyRef.current = ''
    }
    // Otherwise the new slice is still being painted and the view outgrew
    // the old one: the redraw paints it in this task.
    redraw(true)
    return needsMove
  }, [inline, planInkWindowNow, redraw, resolvePaperElement])
  coverZoomPreviewRef.current = coverZoomPreview

  /** A zoom preview that rests: the sharp bitmap for the zoom on screen, before the camera commits. */
  const rasterZoomPreview = useCallback((zoom: number) => {
    if (!inline || activeStrokeRef.current || viewportRasterRef.current) return
    previewRasterZoomRef.current = zoom
    planInkWindowNow(true)
    canvasQualityKeyRef.current = ''
    redraw(true)
  }, [inline, planInkWindowNow, redraw])

  useEffect(() => {
    if (!paperView) return
    const adopt = (view: { zoom: number; rotation: number; pan: { x: number; y: number } }) => {
      viewZoomRef.current = view.zoom
      viewRotationRef.current = view.rotation
      viewPanRef.current = view.pan
    }
    const settle = () => {
      zoomSettleTimerRef.current = null
      zoomInFlightUntilRef.current = 0
      const view = paperView.getView()
      adopt(view)
      // The ink first: the sharp page starts before React renders the board.
      settleZoomedInk()
      // One React render per gesture, not per step: everything that reads
      // the state catches up here. (The toolbar percentage follows the
      // preview on its own, see PaperZoomPercent.)
      setViewZoom(view.zoom)
      setViewRotation(view.rotation)
      setViewPan(view.pan)
    }
    const settleIn = (ms: number) => {
      if (zoomSettleTimerRef.current !== null) window.clearTimeout(zoomSettleTimerRef.current)
      zoomSettleTimerRef.current = window.setTimeout(settle, ms)
    }
    let previewRasterTimer = 0
    let previewRasterFrame = 0
    const clearPreviewRasterTimer = () => {
      if (previewRasterTimer) window.clearTimeout(previewRasterTimer)
      if (previewRasterFrame) window.cancelAnimationFrame(previewRasterFrame)
      previewRasterTimer = 0
      previewRasterFrame = 0
    }
    let zoomCoverFrame = 0
    const initial = paperView.getView()
    adopt(initial)
    setViewZoom(initial.zoom)
    setViewRotation(initial.rotation)
    setViewPan(initial.pan)
    // Fit-width on a PDF often lands before this board's first paint. The
    // resize pass above still rasterised at zoom 1, and CSS zoom then
    // stretched that bitmap for the whole stroke. Re-raster at the camera
    // that is already in effect.
    if (initial.zoom > 1.02) settleZoomedInk(true)
    const unsubscribe = paperView.subscribe((view) => {
      const zoomed = view.zoom !== viewZoomRef.current
      // Cached pages of other notes were painted for the old zoom.
      if (zoomed) {
        inkBitmapCache.clear()
        keptRasterZoomRef.current = null
      }
      adopt(view)
      if (zoomed) {
        zoomInFlightUntilRef.current = performance.now() + ZOOM_SETTLE_MS
        // Before the frame that shows this camera is painted, and after the
        // caller has scrolled the sheet into place: a zoom out must not show
        // rows the bitmap does not hold while the settle waits.
        if (!zoomCoverFrame) {
          zoomCoverFrame = window.requestAnimationFrame(() => {
            zoomCoverFrame = 0
            coverZoomPreview(paperView.getView().zoom)
          })
        }
      }
      settleIn(ZOOM_SETTLE_MS)
    })
    const unsubscribeLiveZoom = paperView.subscribeLiveZoom((zoom, preview, settleMs) => {
      clearPreviewRasterTimer()
      if (!preview) {
        // The gesture is over, its camera committed and the sheet scrolled
        // into place: no burst is left to fold, the sharp page starts now.
        settleIn(0)
        return
      }
      if (coverZoomPreview(zoom)) return
      // A touch pinch commits when the fingers lift, not when they rest: no
      // raster while the hand is still on the glass.
      if (settleMs > PAPER_ZOOM_GESTURE_SETTLE_MS) return
      previewRasterTimer = window.setTimeout(() => {
        previewRasterTimer = 0
        // Two frames more, and past the second one's own preview step: on a
        // busy main thread the timer also runs out while the next step is
        // still queued, and a raster per step would only make the gesture
        // slower. A step that arrives cancels this.
        previewRasterFrame = window.requestAnimationFrame(() => {
          previewRasterFrame = window.requestAnimationFrame(() => {
            previewRasterFrame = 0
            previewRasterTimer = window.setTimeout(() => {
              previewRasterTimer = 0
              rasterZoomPreview(zoom)
            }, 0)
          })
        })
      }, ZOOM_PREVIEW_RASTER_MS)
    })
    return () => {
      unsubscribe()
      unsubscribeLiveZoom()
      clearPreviewRasterTimer()
      if (zoomCoverFrame) window.cancelAnimationFrame(zoomCoverFrame)
      if (zoomSettleTimerRef.current !== null) {
        window.clearTimeout(zoomSettleTimerRef.current)
        zoomSettleTimerRef.current = null
      }
      zoomInFlightUntilRef.current = 0
    }
  }, [coverZoomPreview, paperView, rasterZoomPreview, settleZoomedInk])

  useEffect(() => {
    if (paperView) return
    applyViewTransform(viewZoom, viewRotation, viewPan)
    return () => {
      clearViewTransformTargets()
    }
  }, [applyViewTransform, clearViewTransformTargets, paperView, viewPan, viewRotation, viewZoom])

  // Without a camera host the zoom is this board's own state; settle from it.
  useEffect(() => {
    if (paperView) return
    const timer = window.setTimeout(() => settleZoomedInk(true), 90)
    return () => window.clearTimeout(timer)
  }, [paperView, settleZoomedInk, viewZoom])

  // Refs, not the state snapshot: a document load moves the refs and the
  // sheet in one step, and this pass must not put the previous page back
  // for one frame before the state catches up.
  useEffect(() => {
    applyInkExtentStyles(sourceHeightRef.current, sourceWidthRef.current)
  }, [applyInkExtentStyles, sourceHeight, sourceWidth])

  // The page's first ink, however it came, holds the sheet from then on.
  const pageHasInk = inkCount > 0
  useEffect(() => {
    if (pageHasInk) applyInkExtentStyles(sourceHeightRef.current)
  }, [applyInkExtentStyles, pageHasInk])

  const syncPdfOverlaySource = useCallback(() => {
    const paper = resolvePaperElement()
    if (!paper || !(paper.classList.contains('is-pdf-note') || paper.classList.contains('has-worksheet'))) return false
    if (!paperPagesSized(paper)) return false
    // Ink first: when the sheet is painted taller than the box the ink was placed in, rescale it so every mark keeps
    // its paper pixel. Raising sourceHeight first hid that grow from the rescale and moved the ink down the pages.
    if (pdfOverlayInkNeedsCatchUp(paintedLayoutRef.current.h, paper.offsetHeight)) flushPaintedLayoutGrow()
    const paintedW = Math.max(1, paper.offsetWidth)
    const paintedH = Math.max(1, paper.offsetHeight)
    const overlayH = pdfOverlaySourceHeight(sourceWidthRef.current, paintedW, paintedH)
    if (!shouldSyncPdfOverlaySource(sourceHeightRef.current, overlayH)) return false
    sourceHeightRef.current = overlayH
    setSourceHeight(overlayH)
    applyInkExtentStyles(overlayH, sourceWidthRef.current)
    return true
  }, [applyInkExtentStyles, flushPaintedLayoutGrow, resolvePaperElement])

  useLayoutEffect(() => {
    const paper = resolvePaperElement()
    if (!paper) return
    absorbPaintedOneCanvas()
    syncPdfOverlaySource()
    commitPendingGrowRemap(paper.offsetWidth, paper.offsetHeight)
  }, [absorbPaintedOneCanvas, commitPendingGrowRemap, resolvePaperElement, sourceHeight, sourceWidth, syncPdfOverlaySource])

  // A page without ink is as high as the sheet below its document. Measured before the document came it was higher, and
  // the first stroke would have stretched to that height.
  settleBlankSheetRef.current = () => {
    const paper = resolvePaperElement()
    if (!paper || paper.classList.contains('is-pdf-note') || !paper.classList.contains('has-worksheet')) return
    if (inkHeldRef.current || inkLoadBlocksSave() || activeStrokeRef.current || strokesRef.current.length || sectionsRef.current.length) return
    if (paper.offsetHeight < WRITE_SLACK_HEIGHT || sourceHeightRef.current <= paper.offsetHeight + 1) return
    sourceHeightRef.current = paper.offsetHeight
    paintedLayoutRef.current = { w: paper.offsetWidth, h: paper.offsetHeight }
    setSourceHeight(paper.offsetHeight)
    applyInkExtentStyles(paper.offsetHeight)
  }

  const fitLoadedPageRef = useRef(() => {})
  fitLoadedPageRef.current = () => {
    // Opening a note writes nothing. A page whose ink only comes near its edge stays as it is stored; writing there
    // grows it. Ink beyond the edge gets its room now, on screen only (setPageExtent, `held`).
    openingFitRef.current = true
    try {
      fitPageToInk()
      absorbPaintedOneCanvas()
    } finally {
      openingFitRef.current = false
    }
  }

  // Once per loaded document. fitPageToInk changes identity with every page
  // grow (through setPageExtent/redraw); running this on each grow re-armed
  // the first-paint absorb after every step of the grow it had just caused.
  useEffect(() => {
    fitLoadedPageRef.current()
  }, [drawingId, initialDrawingJson])

  useEffect(() => {
    if (inline && !inputActive) {
      // The pen can be put away while it is still on the sheet (the note's file is gone): what is drawn so far stays.
      if (activePointerRef.current !== null || activeStrokeRef.current) forceEndActivePointerRef.current('watchdog')
      // Leaving pen mode: keep shared paper zoom (text mode uses it too).
      if (!paperView) resetView()
      releaseStuckInputFocus()
      const canvas = canvasRef.current
      if (canvas) {
        const pointerId = activePointerRef.current ?? lastCapturedPointerIdRef.current
        if (pointerId !== null) {
          releasePointerCaptureSafe(activePointerTargetRef.current ?? canvas, pointerId)
          releasePointerCaptureSafe(canvas, pointerId)
        }
        activePointerRef.current = null
        activePointerTargetRef.current = null
        lastCapturedPointerIdRef.current = null
        pointerBoundsRef.current = null
        activeStrokeRef.current = null
        wipeLiveInk()
        activeRenderedPointCountRef.current = 0
      }
    }
  }, [inline, inputActive, paperView, resetView, wipeLiveInk])

  noteErasedInkRef.current = (before, after) => {
    if (before === after) return
    const size = canvasPixelSizeRef.current
    const pageWidth = size.width
    const pageHeight = size.virtualHeight
    if (!(pageWidth > 0) || !(pageHeight > 0)) {
      committedPatchRef.current = null
      return
    }
    const scale = inkStrokePaintScale(pageWidth, size.layoutWidth > 1 ? size.layoutWidth : sourceWidthRef.current)
    const paper = resolvePaperElement()
    const scroller = paper?.closest('.paper-view, .unified-note-view') ?? paper
    const kept = eraseInkKeepingNoteText(
      paperNoteTextOf(scroller),
      before,
      after,
      pageWidth,
      pageHeight,
      (stroke) => inkStrokePaintMargin({ ...stroke, symbolPaths: placedSymbolPaths(stroke) }, scale),
    )
    if (kept.fullClear || kept.hide || kept.unmount || kept.note !== paperNoteTextOf(scroller)) {
      committedPatchRef.current = null
      return
    }
    const rect = kept.patch
    const previous = committedPatchRef.current
    if (!rect || (previous && previous.strokes !== before)) {
      committedPatchRef.current = null
      return
    }
    const chained = previous ? unionBitmapPatch(previous.rect, rect) : rect
    committedPatchRef.current = chained ? { rect: chained, strokes: after } : null
  }

  const eraseAt = useCallback((value: StrokePoint | StrokePoint[]) => {
    const points = Array.isArray(value) ? value : [value]
    const anchor = eraserAnchorRef.current
    const samples = anchor ? [anchor, ...points] : points
    const before = strokesRef.current
    const eraseWith = (list: InkStroke[]) => (eraserMode === 'stroke' ? applyStrokeErase : applyToolErase)(
      list,
      samples,
      eraserSize,
      sourceWidthRef.current,
      sourceHeightRef.current,
    )
    const next = constructionProtects()
      ? eraseSkippingProtected(strokesRef.current, strokeIsLayerProtected, eraseWith)
      : eraseWith(strokesRef.current)
    const last = points.at(-1)
    if (last) eraserAnchorRef.current = last
    const foreign = foreignEraseRef.current
    if (foreign) {
      const surface = canvasRef.current?.closest('.unified-paper') as HTMLElement | null
      const box = surface?.getBoundingClientRect()
      if (box && box.width > 0 && sourceWidthRef.current > 0) {
        const path = samples.map((sample) => ({ x: box.left + sample.x * box.width, y: box.top + sample.y * box.height }))
        if (foreign.erase(path, eraserSize * box.width / sourceWidthRef.current)) gestureChangedRef.current = true
      }
    }
    if (next === before) return
    noteErasedInkRef.current(before, next)
    noteStrokesErased(Math.max(1, before.length - next.length))
    strokesRef.current = next
    gestureChangedRef.current = true
    committedCanvasDirtyRef.current = true
    scheduleRedraw()
  }, [eraserMode, eraserSize, scheduleRedraw])

  const clearShapeDwellTimer = useCallback(() => {
    if (shapeDwellTimerRef.current !== null) {
      window.clearTimeout(shapeDwellTimerRef.current)
      shapeDwellTimerRef.current = null
    }
  }, [])

  const readShapeSnapProfile = useCallback(() => shapeSnapProfile(settings.shapeSnapSensitivity ?? 50), [settings.shapeSnapSensitivity])

  /**
   * A stroke the pen drew on a ruler, set square or compass is a construction:
   * it is already exact and must never be swapped for a recognized figure.
   * The magnet lock covers the usual case; the distance check covers drawing
   * along the edge with the magnet off.
   */
  const strokeUsesDraftingTool = useCallback((points: ReadonlyArray<{ x: number; y: number }>) => {
    if (draftingLockRef.current) return true
    const guides: DraftingToolState[] = []
    if (rulerPoseRef.current) guides.push({ kind: 'ruler', pose: rulerPoseRef.current })
    if (setSquarePoseRef.current) guides.push({ kind: 'setSquare', pose: setSquarePoseRef.current })
    if (!guides.length) return false
    return strokeRunsAlongDraftingTool(points, guides, sourceWidthRef.current, sourceHeightRef.current)
  }, [])

  /** Snap only a confidently recognized figure after a deliberate still hold. */
  const trySnapActiveShape = useCallback(() => {
    if (gestureToolRef.current !== 'pen' || selectionStartRef.current) return false
    const stroke = activeStrokeRef.current
    const profile = readShapeSnapProfile()
    if (!inkStrokeAllowsShapeSnap(stroke) || stroke.points.length < profile.minPoints) return false
    if (strokeUsesDraftingTool(stroke.points)) return false
    // The page as it is now: this can run from a timer set before the page grew.
    const width = sourceWidthRef.current
    const height = sourceHeightRef.current
    const snapped = snapOrTidy(stroke, width, height, settings.shapeSnapSensitivity ?? 50, penDownRef.current)
    if (!snapped || snapped.confidence < profile.minConfidence) return false
    activeStrokeRef.current = {
      ...stroke,
      ...snapped.stroke,
      points: snapped.stroke.points,
    } as InkStroke
    // Force a full live-canvas redraw so the freehand stroke is replaced, not overdrawn.
    activeRenderedPointCountRef.current = 0
    liveCanvasHasInkRef.current = true
    shapeSnappedRef.current = true
    tidiedRawRef.current = snapped.kind === 'figure' ? stroke : null
    heldRawRef.current = { stroke, lastMoveAt: shapeLastMoveAtRef.current }
    standForStepInk(stroke, activeStrokeRef.current)
    const lineEnd = snapped.kind === 'line' ? snapped.stroke.points.at(-1) : null
    const lineStart = snapped.kind === 'line' ? snapped.stroke.points[0] : null
    lineFollowRef.current = lineEnd && lineStart
      ? startLineFollow(
        { x: lineStart.x * width, y: lineStart.y * height },
        { x: lineStart.x, y: lineStart.y },
        { x: lineEnd.x * width, y: lineEnd.y * height },
      )
      : null
    gestureChangedRef.current = true
    scheduleRedraw()
    return true
  }, [readShapeSnapProfile, scheduleRedraw, settings.shapeSnapSensitivity, standForStepInk, strokeUsesDraftingTool])

  /** The sample after a snap: gives the freehand stroke back when the pause was the app standing still, not the pen. */
  const undoFrozenHold = useCallback((event: PointerEvent) => {
    const held = heldRawRef.current
    heldRawRef.current = null
    if (!held || !shapeSnappedRef.current || !resolveInkFinishSample(event)) return
    const first = event.getCoalescedEvents?.()[0] ?? event
    const last = held.stroke.points.at(-1)
    const point = pointFromEvent(first, true)
    if (!last || !point) return
    const leapPx = Math.hypot((point.x - last.x) * sourceWidthRef.current, (point.y - last.y) * sourceHeightRef.current)
    if (!holdWasFreeze({ lastMoveAt: held.lastMoveAt, dwellMs: readShapeSnapProfile().dwellMs }, { at: inkSampleTime(first, performance.now()), leapPx })) return
    activeStrokeRef.current = held.stroke
    activeRenderedPointCountRef.current = 0
    liveCanvasHasInkRef.current = true
    shapeSnappedRef.current = false
    lineFollowRef.current = null
    tidiedRawRef.current = null
  }, [pointFromEvent, readShapeSnapProfile])

  const onShapeDwellElapsed = useCallback(() => {
    shapeDwellTimerRef.current = null
    if (shapeSnappedRef.current || !activeStrokeRef.current || activePointerRef.current === null) return
    const remaining = readShapeSnapProfile().dwellMs - (performance.now() - shapeLastMoveAtRef.current)
    if (remaining > 16) {
      shapeDwellTimerRef.current = window.setTimeout(onShapeDwellElapsed, remaining)
      return
    }
    if (trySnapActiveShape()) return
    // Almost a shape (e.g. circle not fully closed): keep watching while the tip stays down.
    shapeDwellTimerRef.current = window.setTimeout(onShapeDwellElapsed, 180)
  }, [readShapeSnapProfile, trySnapActiveShape])

  const armShapeDwell = useCallback(() => {
    if (gestureToolRef.current !== 'pen' || selectionStartRef.current || shapeSnappedRef.current) return
    const stroke = activeStrokeRef.current
    const profile = readShapeSnapProfile()
    if (!inkStrokeAllowsShapeSnap(stroke) || stroke.points.length < profile.minPoints) return
    if (strokeUsesDraftingTool(stroke.points)) return
    if (shapeDwellTimerRef.current === null) {
      shapeDwellTimerRef.current = window.setTimeout(onShapeDwellElapsed, profile.dwellMs)
    }
  }, [onShapeDwellElapsed, readShapeSnapProfile, strokeUsesDraftingTool])

  const paintActiveStrokeNow = useCallback((predicted: PointerEvent[] = []) => {
    const canvas = canvasRef.current
    const stroke = activeStrokeRef.current
    if (!canvas || !stroke) return false
    let { width: pixelWidth, height: pixelHeight, virtualHeight } = canvasPixelSizeRef.current
    if (!pixelWidth || !pixelHeight || !virtualHeight) {
      redraw(true)
      ;({ width: pixelWidth, height: pixelHeight, virtualHeight } = canvasPixelSizeRef.current)
    }
    if (!pixelWidth || !pixelHeight || !virtualHeight) return false
    const context = canvas.getContext('2d', { alpha: true })
    if (!context) return false
    // Predicted points only ever live in the volatile tail, which the next
    // paint clears and repairs — never an incremental overdraw that would
    // leave a ghost copy of the writing behind.
    // Predicted samples must not draw a tail past a figure that already snapped.
    // Nor on a ruler, set square or compass: predictions are not snapped, and
    // a tail off the guide would show ink that the stored stroke never has.
    const livePredicted = shapeSnapAllowsLiveSample(shapeSnappedRef.current) && !draftingLockRef.current ? predicted : []
    const { layoutWidth: previewLayoutW, layoutHeight: previewLayoutH } = canvasPixelSizeRef.current
    // 14 CSS px on the long page edge. A page-fraction budget is a long line
    // on a tall sheet, which is the spike that flashes and is not stored.
    const previewBudget = 14 / Math.max(previewLayoutW || 0, previewLayoutH || 0, 1)
    const previewPoints = livePredicted.length
      ? collectPreviewInkPoints(
        stroke.points,
        livePredicted.map((sample) => pointFromEvent(sample, true)),
        previewBudget,
      ) as StrokePoint[]
      : []
    return paintLiveInk(context, stroke, previewPoints)
  }, [paintLiveInk, pointFromEvent, redraw])

  /**
   * After the hold straightened a line the pen is still down: the end follows
   * it (axis-locked inside the limit, free outside), the start stays on the
   * pen-down point. Nothing else is added to the stroke.
   */
  const followSnappedLine = useCallback((event: PointerEvent) => {
    const follow = lineFollowRef.current
    const stroke = activeStrokeRef.current
    if (!follow || !stroke || event.type === 'pointerup' || event.type === 'pointercancel') return
    const pen = pointFromEvent(event)
    const template = stroke.points[0]
    if (!pen || !template) return
    const width = sourceWidthRef.current
    const height = sourceHeightRef.current
    keepFollowOnLine(follow, stroke.points, width, height)
    const dead = (2.5 * width) / 210
    const next = followLineSample(follow, { x: pen.x * width, y: pen.y * height }, readShapeSnapProfile().axisSnapRad, dead)
    if (!next.changed) return
    stroke.points = lineFollowPoints(follow, template, width, height)
    activeRenderedPointCountRef.current = 0
    liveCanvasHasInkRef.current = true
    gestureChangedRef.current = true
    scheduleRedraw()
  }, [pointFromEvent, readShapeSnapProfile, scheduleRedraw])

  // deferPaint: the caller paints once for a whole batch of coalesced samples
  // (one canvas pass per input event instead of one per sample).
  const appendPointerEvent = useCallback((event: PointerEvent, deferPaint = false) => {
    keepStepInk()
    // The clean figure is final until this pen lifts. Lift jitter and a
    // continued drag must not add a dot or start freehand on the same contact.
    if (shapeSnappedRef.current) undoFrozenHold(event)
    if (!shapeSnapAllowsLiveSample(shapeSnappedRef.current)) {
      followSnappedLine(event)
      return
    }
    const canvas = canvasRef.current
    const originEl = (inline
      ? (canvas?.closest('.unified-paper') as HTMLElement | null)
      : null) ?? canvas
    const surface = originEl ? readOriginSurface(originEl) : null
    // Unusable/0,0 first — then remap live ink — then leap-filter. Leap
    // against the pre-grow last point would drop the next same-visual sample.
    if (!surface || !acceptUsableInkClient(event, surface, viewRotationRef.current)) return
    let point = pointFromEvent(event)
    if (!point) return
    const live = activeStrokeRef.current
    const lastPoint = live?.points.at(-1) ?? null
    const existingCount = live?.points.length ?? 0
    // Snapshot last before grow. setPageExtent keepMarkOnPage-mutates the
    // live point; feeding that into continueStrokeAfterExtentGrow remaps it
    // twice and the crossing sample is skipped again. The next sample is read
    // on the grown sheet (readOriginSurface measures every time), so nothing
    // of this grow is kept for it: a sheet painted lower than its page (a
    // note with a placed picture) never reached the page's height, stayed
    // "not laid out yet" and moved every later stroke.
    const lastSnapshot = lastPoint ? { x: lastPoint.x, y: lastPoint.y } : null
    const scrollerForStay = originEl?.closest('.unified-note-view') as HTMLElement | null
    const continued = continueLiveWriteStroke({
      last: lastSnapshot,
      current: point,
      page: {
        width: sourceWidthRef.current,
        height: sourceHeightRef.current,
        originX: sourceOriginXRef.current,
        originY: sourceOriginYRef.current,
      },
      // Layout box, like setPageExtent/ensureWriteRoom. The zoomed visual
      // rect is larger than source at zoom > 1, so every grow made the next
      // sample grow again until the page hit WRITE_CAP.
      painted: { width: surface.offsetWidth, height: surface.offsetHeight },
      existingCount,
      minEdgeGrow: minEdgeGrowOf(originEl, sourceHeightRef.current),
      mayGrowLeft,
      stayPut: {
        paperX: 0,
        paperY: 0,
        camX: scrollerForStay?.scrollLeft ?? 0,
        camY: scrollerForStay?.scrollTop ?? 0,
        width: sourceWidthRef.current,
        height: sourceHeightRef.current,
        originX: sourceOriginXRef.current,
        originY: sourceOriginYRef.current,
        editorX: 0,
        editorY: 0,
      },
    })
    if (continued.grew) {
      setPageExtent(continued.grown.height, continued.grown.width, continued.grown.padX, continued.grown.padY)
      // The page caught up with a sheet that had grown already: the points so far move back before this one joins them. Moved
      // with it at the next sample, it stood a leap away from the pen, and the rest of the stroke was dropped.
      keepStepInk()
    }
    point = { ...point, x: continued.current.x, y: continued.current.y }
    // The point itself, not a copy: it moves with the stroke when the page grows, or a held line starts beside the pen.
    if (existingCount === 0) penDownRef.current = point
    const jump = continued.action
    const scroller = originEl?.closest('.unified-note-view') as HTMLElement | null
    const diagnosticNow = performance.now()
    const noteworthy = continued.grew || jump === 'skip'
    if (noteworthy || diagnosticNow - lastDiagnosticAtRef.current > BUG_REPORT_PEN_SAMPLE_MS) {
      lastDiagnosticAtRef.current = diagnosticNow
      if (event.pointerType === 'pen') recordPenLatency(diagnosticNow - event.timeStamp)
      diagnosticLog.record(buildPenDiagnosticEvent({
        at: Date.now(),
        noteId: drawingIdRef.current,
        x: point.x,
        y: point.y,
        pointerType: point.pointerType,
        tool: gestureToolRef.current || tool,
        pageW: sourceWidthRef.current,
        pageH: sourceHeightRef.current,
        padX: sourceOriginXRef.current,
        padY: sourceOriginYRef.current,
        camX: scroller?.scrollLeft ?? 0,
        camY: scroller?.scrollTop ?? 0,
        grew: continued.grew,
        jump: jump === 'skip',
      }))
    }
    if (jump === 'skip') return
    if (jump === 'restart' && live) {
      live.points.splice(0, 1, point)
      activeRenderedPointCountRef.current = 0
      wipeLiveInk()
      if (gestureToolRef.current === 'eraser') {
        eraseAt(point)
        return
      }
      gestureChangedRef.current = true
      if (!deferPaint && !paintActiveStrokeNow()) scheduleRedraw()
      return
    }
    if (gestureToolRef.current === 'eraser') {
      eraseAt(point)
      return
    }
    const stroke = activeStrokeRef.current
    if (!stroke) return
    const previous = stroke.points.at(-1)
    if (previous) {
      const distance = Math.hypot(
        (point.x - previous.x) * sourceWidth,
        (point.y - previous.y) * sourceHeight,
      )
      if (distance < 0.35) {
        // Holding still must still arm the dwell clock. Tablets/mice often send
        // no further moves, so the timeout from the last real point is what snaps.
        armShapeDwell()
        return
      }
      shapeLastMoveAtRef.current = inkSampleTime(event, performance.now())
      clearShapeDwellTimer()
    } else {
      shapeLastMoveAtRef.current = inkSampleTime(event, performance.now())
    }
    const compass = compassPoseRef.current
    if (previous && compass && draftingLockRef.current?.kind === 'compass') {
      // On the compass: a fast pen sends samples far apart, and the segment
      // between two of them is a chord inside the circle. Fill it along the arc.
      const display = { width: Math.max(1, originEl?.offsetWidth ?? 1), height: Math.max(1, originEl?.offsetHeight ?? 1) }
      const heading = compassTurnSign(compass, stroke.points.at(-2), previous, sourceWidthRef.current, sourceHeightRef.current, display)
      const between = compassArcFill(compass, previous, point, sourceWidthRef.current, sourceHeightRef.current, display, heading)
      const lerp = (a: number, b: number, share: number) => a + (b - a) * share
      for (const step of between) {
        stroke.points.push({
          ...point,
          x: step.x,
          y: step.y,
          t: Math.round(lerp(previous.t, point.t, step.share) * 100) / 100,
          pressure: lerp(previous.pressure, point.pressure, step.share),
          tiltX: lerp(previous.tiltX, point.tiltX, step.share),
          tiltY: lerp(previous.tiltY, point.tiltY, step.share),
        })
      }
    }
    stroke.points.push(point)
    gestureChangedRef.current = true
    if (!deferPaint && !paintActiveStrokeNow()) scheduleRedraw()
    armShapeDwell()
    // Writing toward the slice edge moves the slice now — a bitmap copy plus
    // one band, painted in this same event — so live ink is never clipped.
    const sheetHeight = originEl?.offsetHeight || surface.offsetHeight
    const sheetWidth = originEl?.offsetWidth || surface.offsetWidth
    const penOnSheet = { x: point.x * sheetWidth, y: point.y * sheetHeight }
    if (inkWindowGuardHit(inkWindowLayoutRef.current, penOnSheet.y, inkWindowViewportRef.current, sheetHeight)) {
      livePenHintRef.current = penOnSheet
      syncInkWindow()
    } else if (!liveInkWindowHolds(liveWindowLayoutRef.current, penOnSheet)) {
      // The pen reached the live slice's edge: slide the slice toward it and
      // repaint the stroke in progress in this same event.
      livePenHintRef.current = penOnSheet
      syncInkWindow()
    }
  }, [armShapeDwell, clearShapeDwellTimer, eraseAt, followSnappedLine, inline, keepStepInk, mayGrowLeft, paintActiveStrokeNow, pointFromEvent, readOriginSurface, scheduleRedraw, setPageExtent, sourceHeight, sourceWidth, syncInkWindow, tool, undoFrozenHold])

  const commitPendingSolverTap = useCallback(() => {
    const pending = pendingSolverTapRef.current
    if (!pending) return
    window.clearTimeout(pending.timer)
    pendingSolverTapRef.current = null
    pushInkUndoStep(undoRef.current, pending.snapshot)
    endInkRedo()
    strokesRef.current.push(pending.stroke)
    carryStroke(pending.stroke)
    commitStrokeToCanvas(pending.stroke)
    setTokens([])
    setCorrection('')
    setAutomaticResult(null)
    bumpInkRevision({ redrawCommitted: false, appendOnly: true })
    setDirty(true)
    updateHistoryState()
    scheduleRedraw()
  }, [bumpInkRevision, carryStroke, commitStrokeToCanvas, scheduleRedraw, setDirty, updateHistoryState])

  const closeMathSolverSelection = useCallback(() => {
    mathSolverRunRef.current += 1
    setMathSolverSelection(null)
    setMathSolverInput('')
    setMathSolverVariable('')
    setIsMathSolving(false)
  }, [])

  const closeMathCorrectionSession = useCallback(() => {
    mathCorrectionRunRef.current += 1
    setMathCorrectionSession(null)
  }, [])

  const verifyMathCorrectionLines = useCallback(async (
    lines: MathCorrectionLine[],
    rect: SelectionRect,
    existingRunId?: number,
  ) => {
    const runId = existingRunId ?? ++mathCorrectionRunRef.current
    setMathCorrectionSession({ rect, lines, status: 'checking' })
    try {
      const { checkMathStepsSafely } = await import('../lib/mathCheckerClient')
      const checked = await checkMathStepsSafely(lines.map((line) => line.input))
      if (runId !== mathCorrectionRunRef.current) return
      const unconfirmedIndex = lines.findIndex((line) => !line.confirmed && line.recognitionRisk)
      const result: MathCheckResult = unconfirmedIndex >= 0 ? {
        status: 'uncertain',
        errorLineIndex: unconfirmedIndex,
        lines: checked.lines.map((line, index) => index === unconfirmedIndex
          ? { ...line, status: 'uncertain', message: 'Die Handschrifterkennung dieser Zeile ist für eine automatische Fehleraussage zu unsicher.' }
          : index > unconfirmedIndex ? { ...line, status: 'unchecked', message: 'Noch nicht geprüft' } : line),
        message: `Bestätige oder korrigiere zuerst Schritt ${unconfirmedIndex + 1}; mindestens ein Zeichen ist mehrdeutig (${lines[unconfirmedIndex].confidence} % mittlere Sicherheit).`,
      } : checked
      setMathCorrectionSession({ rect, lines, status: 'ready', result })
      setNotice(result.status === 'correct' ? {
        kind: 'success',
        text: result.message,
      } : result.status === 'incorrect' ? {
        kind: 'error',
        text: `${result.message} Die verdächtige Stelle ist rot markiert.`,
      } : {
        kind: 'info',
        text: result.message,
      })
    } catch (error) {
      if (runId !== mathCorrectionRunRef.current) return
      const message = error instanceof Error ? error.message : 'Der Rechenweg konnte nicht geprüft werden.'
      setMathCorrectionSession({ rect, lines, status: 'error', error: message })
      setNotice({ kind: 'error', text: message })
    }
  }, [])

  const analyzeMathCorrectionSelection = useCallback(async (
    rect: SelectionRect,
    selectedStrokes: InkStroke[],
  ) => {
    const runId = ++mathCorrectionRunRef.current
    const groups = groupMathInkLines(selectedStrokes, { width: sourceWidth, height: sourceHeight })
    setMathCorrectionSession({ rect, lines: [], status: 'recognizing' })
    closeConversion()
    setNotice(null)
    try {
      if (groups.length < 2) {
        throw new Error('Im gewählten Bereich wurden nicht mindestens zwei getrennte Rechenzeilen gefunden.')
      }
      if (groups.length > 20) {
        throw new Error('Wähle höchstens 20 Rechenschritte auf einmal aus.')
      }
      const [loaded, recognitionEngine] = await Promise.all([
        resourcesRef.current ?? loadRecognitionResources(),
        loadRecognitionModule(),
      ])
      if (runId !== mathCorrectionRunRef.current) return
      if (!loaded.model.length) {
        throw new Error('Das lokale Standardmodell konnte nicht geladen werden.')
      }
      resourcesRef.current = loaded
      setResources(loaded)
      const lines = groups.map((group, index): MathCorrectionLine => {
        const recognized = recognitionEngine.recognizeExpression(
          cloneStrokes(group.strokes),
          loaded.model,
          loaded.labels,
          'math',
          loaded.layoutExamples,
          recognitionLanguage,
        )
        const usableTokens = recognized.filter((token) => !token.isLayout)
        const averageConfidence = usableTokens.length
          ? Math.round(usableTokens.reduce((sum, token) => sum + token.confidence, 0) / usableTokens.length)
          : 0
        const ambiguousToken = usableTokens.some((token) => {
          const ranked = [...token.alternatives].sort((left, right) => right.confidence - left.confidence)
          return token.confidence < 42 || (
            ranked.length > 1
            && ranked[0].char !== ranked[1].char
            && ranked[0].confidence - ranked[1].confidence < 5
          )
        })
        return {
          id: `math-step-${runId}-${index}`,
          strokes: cloneStrokes(group.strokes),
          tokens: recognized,
          rect: group.rect,
          input: recognitionEngine.recognizedText(recognized, loaded.layoutExamples).trim(),
          latex: recognitionEngine.recognizedLatex(recognized, loaded.layoutExamples).trim(),
          confidence: averageConfidence,
          recognitionRisk: averageConfidence < 62 || ambiguousToken,
          confirmed: false,
        }
      })
      if (runId !== mathCorrectionRunRef.current) return
      await verifyMathCorrectionLines(lines, rect, runId)
    } catch (error) {
      if (runId !== mathCorrectionRunRef.current) return
      const message = error instanceof Error ? error.message : 'Der ausgewählte Rechenweg konnte nicht gelesen werden.'
      setMathCorrectionSession({ rect, lines: [], status: 'error', error: message })
      setNotice({ kind: 'error', text: message })
    }
  }, [closeConversion, recognitionLanguage, sourceHeight, sourceWidth, verifyMathCorrectionLines])

  const openMathSolverAtPoint = useCallback(async (point: Pick<StrokePoint, 'x' | 'y'>) => {
    const selection = selectMathInkAtPoint(handwritingStrokes(strokesRef.current), point, {
      width: sourceWidth,
      height: sourceHeight,
    })
    if (!selection) return
    const runId = ++mathSolverRunRef.current
    clearRecognitionScope()
    closeConversion()
    setMathSolverInput('')
    setMathSolverVariable('')
    setMathSolverSelection({
      rect: selection.rect,
      strokes: cloneStrokes(selection.strokes),
      tokens: [],
      status: 'recognizing',
      input: '',
      latex: '',
      confidence: 0,
    })
    try {
      const [loaded, recognitionEngine] = await Promise.all([
        resourcesRef.current ?? loadRecognitionResources(),
        loadRecognitionModule(),
      ])
      if (runId !== mathSolverRunRef.current) return
      if (!loaded.model.length) {
        throw new Error('Das lokale Standardmodell konnte nicht geladen werden.')
      }
      resourcesRef.current = loaded
      setResources(loaded)
      const recognized = recognitionEngine.recognizeExpression(
        cloneStrokes(selection.strokes),
        loaded.model,
        loaded.labels,
        'math',
        loaded.layoutExamples,
        recognitionLanguage,
      )
      const input = recognitionEngine.recognizedText(recognized, loaded.layoutExamples).trim()
      const latex = recognitionEngine.recognizedLatex(recognized, loaded.layoutExamples).trim()
      const usableTokens = recognized.filter((token) => !token.isLayout)
      const confidence = usableTokens.length
        ? Math.round(usableTokens.reduce((sum, token) => sum + token.confidence, 0) / usableTokens.length)
        : 0
      let initialVariable = ''
      try {
        initialVariable = inspectMathInputSyntax(input).variables[0] ?? ''
      } catch {
        // The editable field remains available when recognition needs a correction.
      }
      setMathSolverInput(input)
      setMathSolverVariable(initialVariable)
      setMathSolverSelection({
        rect: selection.rect,
        strokes: cloneStrokes(selection.strokes),
        tokens: recognized,
        status: 'ready',
        input,
        latex,
        confidence,
      })
    } catch (error) {
      if (runId !== mathSolverRunRef.current) return
      const message = error instanceof Error ? error.message : 'Der ausgewählte Ausdruck konnte nicht gelesen werden.'
      setMathSolverSelection({
        rect: selection.rect,
        strokes: cloneStrokes(selection.strokes),
        tokens: [],
        status: 'error',
        input: '',
        latex: '',
        confidence: 0,
        error: message,
      })
    }
  }, [clearRecognitionScope, closeConversion, recognitionLanguage, sourceHeight, sourceWidth])

  // ── Collapsible sections ──────────────────────────────────────────────────
  // A section is a title band (typed or handwritten) with a body below it. Collapsing lifts
  // the body ink into the section record and pulls the rest of the page up; the
  // flat stroke list stays the only thing painting, erasing and saving look at.

  /** Sheet px the 0–1 ink is measured against right now (the painted sheet, not the lagging page). */
  const sheetPx = useCallback(() => savedInkPage(
    { width: sourceWidthRef.current, height: sourceHeightRef.current },
    paintedLayoutRef.current,
  ), [])

  const commitSections = useCallback((next: InkSection<InkStroke>[]) => {
    const sorted = sortSections(next)
    sectionsRef.current = sorted
    setSections(sorted)
  }, [])

  const cloneSectionStroke = useCallback((stroke: InkStroke, points: StrokePoint[]): InkStroke => ({ ...stroke, points }), [])

  // Placed pictures (WorksheetLayer) are on the same sheet as the ink: a section edit moves them like ink.
  // Before, they stayed on their paper pixel while the ink and bands moved, so a fold left a picture on top of the
  // next section and a move or resize slid the ink out from under it.

  /**
   * The pictures and text boxes on show as stand-ins (0–1 of the sheet), and the sheet's layout px per sheet px.
   * Reads only: `beginSectionPictures` keeps them for an edit, a height drag only asks where its floor is.
   */
  const readSectionPictures = useCallback((): { standIns: InkStroke[]; layoutScale: number } => {
    const paper = resolvePaperElement()
    if (!paper || paper.classList.contains('is-pdf-note')) return { standIns: [], layoutScale: 0 }
    // The bands are laid out as fractions of this box, so its height is the sheet's height in layout px.
    // Measured even with no picture on show: an unfold may bring folded ones back.
    const overlay = paper.querySelector<HTMLElement>('.lw-ink-sections')
    const layoutHeight = overlay?.offsetHeight ?? 0
    const layoutScale = layoutHeight > 0 ? layoutHeight / Math.max(1, sheetPx().height) : 0
    if (!(layoutHeight > 0)) return { standIns: [], layoutScale }
    const pictures = readSheetPictures(paper)
    const unit = sheetPictureUnitPx(paper)
    const standIns: InkStroke[] = unit > 0 ? pictures.map((picture) => pictureStandIn(picture.id, picture.top * unit / layoutHeight, picture.bottom * unit / layoutHeight)) : []
    // Text boxes: the top edge from the note's text fields (the layer's own rule), the height as the layer shows it.
    const sheet = { width: paper.offsetWidth, height: paper.offsetHeight }
    const folded = new Set(hiddenSectionTextFieldIds(sectionsRef.current))
    if (sheet.width > 1 && sheet.height > 1) {
      for (const field of textFieldsRef.current) {
        if (folded.has(field.id) || field.side || field.form) continue
        const top = noteTextFieldTopPx(field, sheet)
        const box = paper.querySelector<HTMLElement>(`[data-note-text-field="${CSS.escape(field.id)}"]`)?.closest<HTMLElement>('.note-text-field')
        const height = box && box.offsetHeight > 0 ? box.offsetHeight : field.fontSize * 1.5 + 8
        standIns.push(textFieldStandIn(field.id, top / layoutHeight, (top + height) / layoutHeight))
      }
    }
    return { standIns, layoutScale }
  }, [resolvePaperElement, sheetPx])

  /** Picks up the pictures and text boxes on show as stand-ins, so the section edit that follows moves them with the ink. */
  const beginSectionPictures = useCallback(() => {
    const { standIns, layoutScale } = readSectionPictures()
    pictureStandInsRef.current = standIns
    pictureSheetLayoutRef.current = layoutScale
  }, [readSectionPictures])

  /** The strokes a section plan looks at: the ink plus the pictures and text boxes on show. */
  const withSectionPictures = useCallback((strokes: InkStroke[]): InkStroke[] => (
    pictureStandInsRef.current.length ? [...strokes, ...pictureStandInsRef.current] : strokes
  ), [])

  /** Pictures and text boxes folded away in `section` come back as stand-ins in its hidden ink, so the expand puts them back like strokes. */
  const revealSectionPictures = useCallback((section: InkSection<InkStroke>) => {
    const hidden = section.hidden
    if (!hidden?.pictures?.length && !hidden?.textFields?.length) return
    hidden.strokes = [
      ...hidden.strokes,
      ...(hidden.pictures ?? []).map((picture) => pictureStandIn(picture.id, picture.y, picture.y)),
      ...(hidden.textFields ?? []).map((field) => textFieldStandIn(field.id, field.y, field.y)),
    ]
    delete hidden.pictures
    delete hidden.textFields
  }, [])

  /**
   * Ends the edit: stand-ins a fold took into a body become that body's picture and text box places, the others
   * tell their picture or text box where it went. Returns `live` without stand-ins. Every path through a section
   * edit ends here.
   */
  const finishSectionPictures = useCallback((live: InkStroke[]): InkStroke[] => {
    const before = pictureStandInsRef.current
    pictureStandInsRef.current = []
    const place = (stroke: InkStroke) => Math.min(1, Math.max(0, strokeTop(stroke)))
    const settle = (list: readonly InkSection<InkStroke>[]) => {
      for (const section of list) {
        const hidden = section.hidden
        if (!hidden) continue
        const inside = hidden.strokes.filter(isPlacedStandIn)
        if (inside.length) {
          hidden.strokes = hidden.strokes.filter((stroke) => !isPlacedStandIn(stroke))
          const pictures = new Map((hidden.pictures ?? []).map((picture) => [picture.id, picture]))
          const fields = new Map((hidden.textFields ?? []).map((field) => [field.id, field]))
          for (const stroke of inside) {
            const pictureId = pictureIdOf(stroke)
            const fieldId = textFieldIdOf(stroke)
            if (pictureId) pictures.set(pictureId, { id: pictureId, y: place(stroke) })
            else if (fieldId) fields.set(fieldId, { id: fieldId, y: place(stroke) })
          }
          if (pictures.size) hidden.pictures = [...pictures.values()]
          if (fields.size) hidden.textFields = [...fields.values()]
        }
        settle(hidden.sections)
      }
    }
    settle(sectionsRef.current)
    const kept = live.some(isPlacedStandIn) ? live.filter((stroke) => !isPlacedStandIn(stroke)) : live
    const paper = resolvePaperElement()
    const hidden = hiddenSectionPictureIds(sectionsRef.current)
    const hiddenFields = hiddenSectionTextFieldIds(sectionsRef.current)
    if (!paper) return kept
    const moves: Record<string, number> = {}
    const fieldTops: Record<string, number> = {}
    const shown = [...before, ...live.filter(isPlacedStandIn)]
    if (shown.length) {
      const unit = sheetPictureUnitPx(paper)
      // Same layout scale as at the start: the sheet may have grown or shrunk by the edit, the scale did not.
      const layoutHeight = sheetPx().height * pictureSheetLayoutRef.current
      const folded = new Set(hidden)
      const foldedFields = new Set(hiddenFields)
      for (const stroke of shown) {
        const id = pictureIdOf(stroke)
        const fieldId = textFieldIdOf(stroke)
        if (id && !folded.has(id) && unit > 0 && layoutHeight > 0) moves[id] = strokeTop(stroke) * layoutHeight / unit
        if (fieldId && !foldedFields.has(fieldId) && layoutHeight > 0) fieldTops[fieldId] = strokeTop(stroke) * layoutHeight
      }
    }
    publishSectionPictures(paper, { moves, hidden })
    publishSectionTextFields(paper, hiddenFields)
    // The boxes take their new place in the note's text fields (geometry only: App keeps the newest text).
    const placed = noteTextFieldsAfterSectionMoves(textFieldsRef.current, fieldTops, { width: paper.offsetWidth, height: paper.offsetHeight })
    if (placed !== textFieldsRef.current) {
      textFieldsRef.current = placed
      onTextFieldsExtentRef.current?.(placed)
    }
    return kept
  }, [resolvePaperElement, sheetPx])

  // A loaded or synced note may hold folded pictures and text boxes: their layers hide them (and show the others).
  useEffect(() => {
    const paper = resolvePaperElement()
    if (!paper || paper.classList.contains('is-pdf-note')) return
    publishSectionPictures(paper, { moves: {}, hidden: hiddenSectionPictureIds(sections) })
    publishSectionTextFields(paper, hiddenSectionTextFieldIds(sections))
  }, [resolvePaperElement, sections])
  // The paper outlives the board (a note without a board may open next, maybe a copy with the same box ids): no box
  // stays hidden for a fold of a board that is gone.
  useEffect(() => {
    const paper = resolvePaperElement()
    return () => { if (paper) publishSectionTextFields(paper, []) }
  }, [resolvePaperElement])

  /**
   * Ink moved, so the committed bitmap is repainted and the page saved. Collapse
   * and expand take strokes off the sheet and put them back at other positions;
   * an undo snapshot from before would resurrect them where they no longer
   * belong, so those two start the history afresh.
   */
  /** `pageHeightForHeads` of this page. The sheet of a PDF is its pages and does not grow for a head. */
  const headsNeedHeight = useCallback((sheetHeight: number, pageHeight: number) => (
    resolvePaperElement()?.classList.contains('is-pdf-note') ? pageHeight : pageHeightForHeads(sectionsRef.current, sheetHeight, pageHeight)
  ), [resolvePaperElement])

  const afterSectionChange = useCallback((options: { resetHistory?: boolean } = {}) => {
    if (options.resetHistory) {
      undoRef.current = []
      redoRef.current = []
      updateHistoryState()
    }
    clearRecognitionScope()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    canvasQualityKeyRef.current = ''
    bumpInkRevision({ redrawCommitted: true })
    setDirty(true)
    // Every head stays on the page: only its height grows, nothing moves on the paper.
    const { height } = sheetPx()
    const needed = headsNeedHeight(height, height)
    if (needed > height) setPageExtent(needed, sourceWidthRef.current)
    fitPageToInk()
    planInkWindowNow()
    redraw(true)
  }, [bumpInkRevision, clearRecognitionScope, closeMathCorrectionSession, closeMathSolverSelection, fitPageToInk, headsNeedHeight, planInkWindowNow, redraw, setDirty, setPageExtent, sheetPx, updateHistoryState])

  /** The page height a section step may shrink to: what hung below the page is not taken off the heads above it. `sheet`: the one the sections are measured against now. */
  const shrunkPageHeight = useCallback((height: number, sheet: { height: number }) => (
    headsNeedHeight(sheet.height, Math.max(WRITE_SLACK_HEIGHT, height))
  ), [headsNeedHeight])

  /** Grows the write page by `px` at the bottom without moving any mark; returns the sheet after the grow. */
  const growSheetBy = useCallback((px: number) => {
    if (px > 0) setPageExtent(sourceHeightRef.current + px, sourceWidthRef.current)
    return sheetPx()
  }, [setPageExtent, sheetPx])

  const insertSectionAt = useCallback((y: number) => {
    const id = `section-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
    const plan = planInsertSection(sectionsRef.current, y, sheetPx(), id)
    if (!plan) return false
    beginSectionPictures()
    // Tracked before the grow so the new edges are remapped like every other point.
    sectionsRef.current = [...sectionsRef.current, plan.section]
    const sheet = growSheetBy(plan.growPx)
    insertSection(plan, sectionsRef.current, sheet, forEachTrackedStroke)
    strokesRef.current = finishSectionPictures(strokesRef.current)
    commitSections(sectionsRef.current)
    afterSectionChange()
    return true
  }, [afterSectionChange, beginSectionPictures, commitSections, finishSectionPictures, forEachTrackedStroke, growSheetBy, sheetPx])

  const insertSubsectionAt = useCallback((y: number) => {
    const id = `section-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
    const plan = planInsertSection(sectionsRef.current, y, sheetPx(), id, { nested: true })
    if (!plan) return false
    beginSectionPictures()
    sectionsRef.current = [...sectionsRef.current, plan.section]
    const sheet = growSheetBy(plan.growPx)
    insertSection(plan, sectionsRef.current, sheet, forEachTrackedStroke)
    strokesRef.current = finishSectionPictures(strokesRef.current)
    commitSections(sectionsRef.current)
    afterSectionChange()
    return true
  }, [afterSectionChange, beginSectionPictures, commitSections, finishSectionPictures, forEachTrackedStroke, growSheetBy, sheetPx])

  const toggleSection = useCallback((id: string) => {
    const section = sectionsRef.current.find((entry) => entry.id === id)
    if (!section || activeStrokeRef.current) return
    // Only a section folds a heading. A subsection is not a markdown heading.
    const foldHeading = (collapsed: boolean) => {
      if (section.parentId === null) onSectionFoldRef.current?.(topLevelSectionIndex(sectionsRef.current, id), collapsed)
    }
    beginSectionPictures()
    if (section.collapsed) {
      const hiddenPx = section.hidden?.heightPx ?? 0
      revealSectionPictures(section)
      const sheet = growSheetBy(hiddenPx)
      strokesRef.current = expandSection(strokesRef.current, sectionsRef.current, section, sheet, forEachTrackedStroke, cloneSectionStroke)
    } else {
      const sheet = sheetPx()
      // A picture whose top is in the body folds away with it, and the body reaches down to hold it all.
      const plan = planCollapse(withSectionPictures(strokesRef.current), sectionsRef.current, section, sheet)
      if (!plan) {
        finishSectionPictures(strokesRef.current)
        return
      }
      strokesRef.current = collapseSection(plan, withSectionPictures(strokesRef.current), sectionsRef.current, sheet, forEachTrackedStroke, cloneSectionStroke)
      // The text folds while the page still holds the sheet, so the page then shrinks to what is left on it.
      foldHeading(true)
      if (plan.hiddenPx > 0) setPageExtent(shrunkPageHeight(sourceHeightRef.current - plan.hiddenPx, sheet), sourceWidthRef.current)
    }
    strokesRef.current = finishSectionPictures(strokesRef.current)
    indexedStrokeCountRef.current = handwritingStrokes(strokesRef.current).length
    commitSections([...sectionsRef.current])
    if (!section.collapsed) foldHeading(false)
    afterSectionChange({ resetHistory: true })
  }, [afterSectionChange, beginSectionPictures, cloneSectionStroke, commitSections, finishSectionPictures, forEachTrackedStroke, growSheetBy, revealSectionPictures, setPageExtent, sheetPx, shrunkPageHeight, withSectionPictures])

  /** Takes the bands of a step off the sheet or puts them back. Titles typed meanwhile in other bands stay. */
  const switchBands = useCallback((step: SectionShiftStep) => {
    if (activeStrokeRef.current) return 0
    const live = sectionsRef.current
    if (step.deltaPx > 0) {
      const off = live.filter((section) => step.bands?.includes(section.id))
      if (!off.length) return 0
      // Undo ends with the note, a fold or its limit: the typed titles stay on the page as text, not only in the step.
      const taken: (() => void)[] = []
      const paper = resolvePaperElement()
      const sheet = sheetPx()
      for (const section of off) {
        const title = section.title.trim()
        if (!title) continue
        const back = paper && onSectionTitleOutRef.current?.(title, {
          x: section.left + 78 / sheet.width,
          y: (section.top.y + section.bodyTop.y) / 2 - 18 / sheet.height,
          aspect: paper.offsetHeight / Math.max(1, paper.offsetWidth),
        })
        if (!back) {
          for (const undoOne of taken) undoOne()
          setNotice({ kind: 'info', text: 'Der Titel würde verloren gehen. Lösche ihn zuerst, dann lässt sich der Abschnitt auflösen.' })
          return 0
        }
        taken.push(back)
      }
      step.titles = taken.length ? () => { for (const back of taken) back() } : undefined
      step.held = holdBands(off)
      commitSections(live.filter((section) => !off.includes(section)))
    } else {
      const held = step.held
      if (!held) return 0
      const back = held.sections.filter((section) => !live.some((entry) => entry.id === section.id))
      for (const section of back) {
        const [top, bodyTop] = held.marks[held.sections.indexOf(section)].points
        section.top.y = top.y
        section.bodyTop.y = bodyTop.y
        // All bands share their edges: the ones on the sheet may have been dragged since.
        const [left, width] = live.length ? [live[0].left, live[0].width]
          : [section.left === 0 ? 0 : top.x, section.width === 1 ? 1 : bodyTop.x]
        section.left = clampSectionLeft(left, clampSectionWidth(width))
        section.width = clampSectionWidth(width)
      }
      step.held = undefined
      commitSections([...live, ...back])
      if (step.titles) {
        titlesAfterRef.current = [...titlesAfterRef.current, step.titles]
        step.titles = undefined
        window.setTimeout(() => { if (mountedRef.current && dirtyRef.current) void saveLatestRef.current() }, 0)
      }
    }
    afterSectionChange()
    return step.deltaPx
  }, [afterSectionChange, commitSections, resolvePaperElement, sheetPx])

  /**
   * Moves the bottom edge of a section body (the next header) by `deltaPx`, or
   * with `header` the section's own header into the free room above it (and back).
   * Ink and text above stay on their paper pixel; everything below the edge
   * moves with it, and the sheet grows or shrinks by the same amount. Returns
   * the px really applied (moving up stops at the ink above).
   */
  const applySectionShift = useCallback((step: SectionShiftStep) => {
    if (step.bands) return switchBands(step)
    const { sectionId, deltaPx, header } = step
    const section = sectionsRef.current.find((entry) => entry.id === sectionId)
    if (!section || activeStrokeRef.current) return 0
    const sheet = sheetPx()
    const edge = header ? section.top.y : nextSectionTop(sectionsRef.current, section)
    if (edge === null) return 0
    const target = edge + deltaPx / sheet.height
    const room = MAX_SOURCE_HEIGHT - sourceHeightRef.current
    // A picture in the body counts as its content: a body is not made shorter than the pictures in it.
    beginSectionPictures()
    const content = withSectionPictures(strokesRef.current)
    const plan = !header
      ? planBodyResize(content, sectionsRef.current, section, target, sheet, room)
      : deltaPx < 0
        ? planSectionRaise(content, sectionsRef.current, section, target, sheet)
        : Math.min(deltaPx, room) > 0 ? { deltaPx: Math.min(deltaPx, room), next: section } : null
    if (!plan) {
      finishSectionPictures(strokesRef.current)
      return 0
    }
    if (plan.deltaPx > 0) {
      applyBodyResize(plan, sectionsRef.current, growSheetBy(plan.deltaPx), forEachTrackedStroke)
    } else {
      applyBodyResize(plan, sectionsRef.current, sheet, forEachTrackedStroke)
      setPageExtent(shrunkPageHeight(sourceHeightRef.current + plan.deltaPx, sheet), sourceWidthRef.current)
    }
    strokesRef.current = finishSectionPictures(strokesRef.current)
    commitSections([...sectionsRef.current])
    afterSectionChange()
    return plan.deltaPx
  }, [afterSectionChange, beginSectionPictures, commitSections, finishSectionPictures, forEachTrackedStroke, growSheetBy, setPageExtent, sheetPx, shrunkPageHeight, switchBands, withSectionPictures])

  /** A resize or move by the user: one undo step, shared with the pen history. */
  const shiftSectionAsStep = useCallback((step: SectionShiftStep) => {
    const applied = applySectionShift(step)
    if (!applied) return false
    const entry = snapshotStrokes(strokesRef.current)
    resizeStepsRef.current.set(entry, { ...step, deltaPx: -applied })
    pushInkUndoStep(undoRef.current, entry)
    endInkRedo()
    updateHistoryState()
    return true
  }, [applySectionShift, updateHistoryState])

  /** Removes the band; ink stays where it is, a collapsed body comes back first so nothing is lost. */
  const removeSection = useCallback((id: string) => {
    const section = sectionsRef.current.find((entry) => entry.id === id)
    if (!section || activeStrokeRef.current) return
    let resetHistory = false
    beginSectionPictures()
    const release = (target: InkSection<InkStroke>) => {
      if (!target.collapsed) return
      revealSectionPictures(target)
      const sheet = growSheetBy(target.hidden?.heightPx ?? 0)
      strokesRef.current = expandSection(strokesRef.current, sectionsRef.current, target, sheet, forEachTrackedStroke, cloneSectionStroke)
      resetHistory = true
    }
    release(section)
    const children = () => sectionsRef.current.filter((entry) => entry.parentId === section.id)
    for (const child of children()) release(child)
    strokesRef.current = finishSectionPictures(strokesRef.current)
    if (resetHistory) indexedStrokeCountRef.current = handwritingStrokes(strokesRef.current).length
    const drop = new Set([section.id, ...children().map((entry) => entry.id)])
    if (resetHistory) afterSectionChange({ resetHistory })
    // An undo step: it brings the band back with its typed title.
    shiftSectionAsStep({ sectionId: section.id, deltaPx: 1, bands: [...drop] })
  }, [afterSectionChange, beginSectionPictures, cloneSectionStroke, finishSectionPictures, forEachTrackedStroke, growSheetBy, revealSectionPictures, shiftSectionAsStep])

  const resizeSectionBody = useCallback((id: string, deltaPx: number) => shiftSectionAsStep({ sectionId: id, deltaPx }), [shiftSectionAsStep])
  const raiseSection = useCallback((id: string, deltaPx: number) => shiftSectionAsStep({ sectionId: id, deltaPx, header: true }), [shiftSectionAsStep])

  /** Undo for a handle that has focus in keyboard mode: only when the last step was a resize or a move into free room. */
  const undoBodyResize = useCallback((redo: boolean) => {
    const stack = redo ? redoRef.current : undoRef.current
    const top = stack[stack.length - 1]
    if (!top || !resizeStepsRef.current.has(top)) return false
    if (redo) redoNowRef.current()
    else undoNowRef.current()
    return true
  }, [])

  const [sectionResizeY, setSectionResizeY] = useState<number | null>(null)

  const beginBodyResizeDrag = useCallback((id: string, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    event.stopPropagation()
    event.preventDefault()
    const handle = event.currentTarget
    const originY = event.clientY
    handle.focus({ preventScroll: true })
    handle.setPointerCapture(event.pointerId)
    let dragging = false
    // The pointer keeps its distance from the edge it grabbed.
    const grabbed = pointFromEvent(event.nativeEvent)
    const grabbedSection = sectionsRef.current.find((entry) => entry.id === id)
    const grabbedEdge = grabbedSection ? nextSectionTop(sectionsRef.current, grabbedSection) : null
    const grabOffset = grabbed && grabbedEdge !== null ? grabbed.y - grabbedEdge : 0
    // The lowest ink of the body cannot change while the handle is dragged (no pen is down): scan the strokes once,
    // not on every pointermove (a page with thousands of strokes made each move cost several frames).
    // Pictures count like ink, as in the drop (applySectionShift): the guide stops where the drop will stop.
    let dragMinBodyPx: number | undefined
    const targetFor = (ev: PointerEvent) => {
      const section = sectionsRef.current.find((entry) => entry.id === id)
      const point = pointFromEvent(ev)
      if (!section || !point) return null
      const sheet = sheetPx()
      if (dragMinBodyPx === undefined) {
        const { standIns } = readSectionPictures()
        dragMinBodyPx = minBodyHeightPx(standIns.length ? [...strokesRef.current, ...standIns] : strokesRef.current, sectionsRef.current, section, sheet)
      }
      const plan = planBodyResize(strokesRef.current, sectionsRef.current, section, point.y - grabOffset, sheet, MAX_SOURCE_HEIGHT - sourceHeightRef.current, dragMinBodyPx)
      const nextTop = nextSectionTop(sectionsRef.current, section)
      return nextTop === null ? null : { deltaPx: plan?.deltaPx ?? 0, y: nextTop + (plan?.deltaPx ?? 0) / sheet.height }
    }
    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientY - originY) < 4) return
      dragging = true
      setSectionResizeY(targetFor(ev)?.y ?? null)
    }
    const onUp = (ev: PointerEvent) => {
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onUp)
      setSectionResizeY(null)
      if (!dragging || ev.type === 'pointercancel') return
      const target = targetFor(ev)
      if (target && target.deltaPx !== 0) resizeSectionBody(id, target.deltaPx)
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onUp)
  }, [pointFromEvent, readSectionPictures, resizeSectionBody, sheetPx])

  const toggleMergePick = useCallback((id: string) => {
    setMergePickIds((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]))
  }, [])

  /**
   * The topmost chosen band stays and covers every band down through the
   * lowest chosen one. Those bands are removed. Ink stays on the page. A
   * collapsed band is opened first so its ink is not dropped with the band.
   */
  const commitMerge = useCallback(() => {
    if (activeStrokeRef.current) return
    let resetHistory = false
    beginSectionPictures()
    const release = (target: InkSection<InkStroke>) => {
      if (!target.collapsed) return
      revealSectionPictures(target)
      const sheet = growSheetBy(target.hidden?.heightPx ?? 0)
      strokesRef.current = expandSection(strokesRef.current, sectionsRef.current, target, sheet, forEachTrackedStroke, cloneSectionStroke)
      resetHistory = true
    }
    const expandTree = (target: InkSection<InkStroke>) => {
      release(target)
      for (const child of sectionsRef.current.filter((entry) => entry.parentId === target.id)) expandTree(child)
    }
    const chosen = () => mergePickIds.filter((id) => sectionsRef.current.some((entry) => entry.id === id))
    for (const id of chosen()) {
      const section = sectionsRef.current.find((entry) => entry.id === id)
      if (section) expandTree(section)
    }
    let plan = planMergeSections(sectionsRef.current, chosen())
    if (plan) {
      for (const id of plan.removeIds) {
        const section = sectionsRef.current.find((entry) => entry.id === id)
        if (section) expandTree(section)
      }
      const keeperId = plan.keeperId
      const keeper = sectionsRef.current.find((entry) => entry.id === keeperId)
      if (keeper) expandTree(keeper)
      plan = planMergeSections(sectionsRef.current, chosen())
    }
    strokesRef.current = finishSectionPictures(strokesRef.current)
    if (!plan) return
    if (resetHistory) indexedStrokeCountRef.current = handwritingStrokes(strokesRef.current).length
    setMergePicking(false)
    setMergePickIds([])
    if (resetHistory) afterSectionChange({ resetHistory })
    // An undo step, like dissolving a band: the titles of the merged bands come back with it.
    const kept = sectionsAfterMerge(sectionsRef.current, plan.removeIds)
    shiftSectionAsStep({ sectionId: plan.keeperId, deltaPx: 1, bands: sectionsRef.current.filter((entry) => !kept.includes(entry)).map((entry) => entry.id) })
  }, [afterSectionChange, beginSectionPictures, cloneSectionStroke, finishSectionPictures, forEachTrackedStroke, growSheetBy, mergePickIds, revealSectionPictures, shiftSectionAsStep])

  /** A stroke near the bottom of a body pushes the next header down: writing inside a section never runs out of room. */
  const ensureSectionRoom = useCallback((stroke: InkStroke) => {
    if (!sectionsRef.current.length) return false
    const plan = planBodyRoom(stroke, sectionsRef.current, sheetPx())
    if (!plan) return false
    beginSectionPictures()
    const sheet = growSheetBy(plan.growPx)
    growBodyRoom(plan, sectionsRef.current, sheet, forEachTrackedStroke)
    strokesRef.current = finishSectionPictures(strokesRef.current)
    commitSections([...sectionsRef.current])
    afterSectionChange()
    return true
  }, [afterSectionChange, beginSectionPictures, commitSections, finishSectionPictures, forEachTrackedStroke, growSheetBy, sheetPx])

  /** Sections whose header band already holds ink. A typed title hides the placeholder too. */
  const titledSectionIds = useMemo(() => {
    void revision
    return new Set(sections.filter((section) => headerStrokeCount(strokesRef.current, section) > 0).map((section) => section.id))
  }, [revision, sections])

  const beginBandPlacement = useCallback((kind: 'section' | 'subsection') => {
    clearRecognitionScope()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    setMergePicking(false)
    setMergePickIds([])
    setSectionPlacing((current) => current === kind ? null : kind)
  }, [clearRecognitionScope, closeMathCorrectionSession, closeMathSolverSelection])

  /**
   * Moves a section among its siblings. Header, body ink and subsections travel
   * together. The note text is not part of the band, so it stays where it is.
   */
  const moveSectionTo = useCallback((id: string, toIndex: number) => {
    if (activeStrokeRef.current) return false
    beginSectionPictures()
    const moved = reorderSection(withSectionPictures(strokesRef.current), sectionsRef.current, id, toIndex, sheetPx(), forEachTrackedStroke)
    strokesRef.current = finishSectionPictures(strokesRef.current)
    if (!moved) return false
    commitSections([...sectionsRef.current])
    afterSectionChange({ resetHistory: true })
    return true
  }, [afterSectionChange, beginSectionPictures, commitSections, finishSectionPictures, forEachTrackedStroke, sheetPx, withSectionPictures])

  const [sectionDropY, setSectionDropY] = useState<number | null>(null)

  const beginSectionReorderDrag = useCallback((id: string, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    event.stopPropagation()
    event.preventDefault()
    const handle = event.currentTarget
    const originY = event.clientY
    handle.focus({ preventScroll: true })
    handle.setPointerCapture(event.pointerId)
    let dragging = false
    // The header keeps its distance from the pointer that grabbed it.
    const grabbed = pointFromEvent(event.nativeEvent)
    const grabbedSection = sectionsRef.current.find((entry) => entry.id === id)
    const grabOffset = grabbed && grabbedSection ? grabbed.y - grabbedSection.top.y : 0
    // No pen is down during the drag, so the room above is scanned once, not on every pointermove.
    let limit: number | undefined
    const dropFor = (ev: PointerEvent) => {
      const point = pointFromEvent(ev)
      const section = sectionsRef.current.find((entry) => entry.id === id)
      if (!point || !section) return null
      const sheet = sheetPx()
      limit ??= sectionRaiseLimit(strokesRef.current, sectionsRef.current, section, sheet)
      const drop = planSectionDrag(strokesRef.current, sectionsRef.current, id, point.y, point.y - grabOffset, sheet, limit)
      if (!drop) return null
      if (drop.kind === 'raise') return { ...drop, markY: section.top.y + drop.plan.deltaPx / sheet.height }
      const layout = sectionMoveLayout(strokesRef.current, sectionsRef.current, id, sheet)
      return layout ? { ...drop, markY: sectionReorderMark(layout.spans, layout.fromIndex, drop.toIndex) } : null
    }
    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientY - originY) < 4) return
      dragging = true
      setSectionDropY(dropFor(ev)?.markY ?? null)
    }
    const onUp = (ev: PointerEvent) => {
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onUp)
      setSectionDropY(null)
      if (!dragging || ev.type === 'pointercancel') return
      const drop = dropFor(ev)
      if (drop?.kind === 'reorder') moveSectionTo(id, drop.toIndex)
      else if (drop) raiseSection(id, drop.plan.deltaPx)
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onUp)
  }, [moveSectionTo, pointFromEvent, raiseSection, sheetPx])

  /**
   * Typed title only. Ink, the page, the note text and the markdown heading stay
   * where they are — a title is not a fold and not a stroke.
   */
  const setSectionTitle = useCallback((id: string, value: string) => {
    const section = sectionsRef.current.find((entry) => entry.id === id)
    if (!section) return
    const next = value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, SECTION_TITLE_MAX)
    if (section.title === next) return
    pageEditedRef.current = true
    section.title = next
    commitSections([...sectionsRef.current])
    setDirty(true)
    // A title bumps no ink revision. Without this the debounced autosave never arms, and a write already in
    // flight would see an unchanged revision and mark the page clean without the new title.
    bumpRevision()
  }, [bumpRevision, commitSections, setDirty])

  /** Right edge only. Every band takes the same edges. Ink, the page and the note text stay where they are. */
  const setSubsectionWidth = useCallback((id: string, width: number) => {
    const next = applySharedSectionEdges(sectionsRef.current, id, { width })
    if (!next.changed) return false
    commitSections([...sectionsRef.current])
    return true
  }, [commitSections])

  /** Left edge only. Every band takes the same edges. Ink, the page and the note text stay where they are. */
  const setSubsectionLeft = useCallback((id: string, left: number) => {
    const next = applySharedSectionEdges(sectionsRef.current, id, { left })
    if (!next.changed) return false
    commitSections([...sectionsRef.current])
    return true
  }, [commitSections])

  const beginSubsectionWidthDrag = useCallback((id: string, event: ReactPointerEvent<HTMLElement>) => {
    event.stopPropagation()
    event.preventDefault()
    const handle = event.currentTarget
    const moveLeft = handle.dataset.edge === 'left'
    handle.setPointerCapture(event.pointerId)
    let moved = false
    const onMove = (ev: PointerEvent) => {
      const point = pointFromEvent(ev)
      if (!point) return
      if (moveLeft ? setSubsectionLeft(id, point.x) : setSubsectionWidth(id, point.x)) moved = true
    }
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onUp)
      if (!moved) return
      setDirty(true)
      bumpRevision()
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onUp)
  }, [bumpRevision, pointFromEvent, setDirty, setSubsectionLeft, setSubsectionWidth])

  /** The section bands are memoized (see sectionBands): they call these through the ref, never a stale copy. */
  const sectionActionsNow = { beginBodyResizeDrag, resizeSectionBody, raiseSection, undoBodyResize, toggleMergePick, toggleSection, beginSectionReorderDrag, moveSectionTo, removeSection, setSectionTitle, beginSubsectionWidthDrag, setSubsectionLeft, setSubsectionWidth, setDirty, bumpRevision }
  const sectionActions = useRef(sectionActionsNow)
  sectionActions.current = sectionActionsNow

  useEffect(() => {
    if (!sectionPlacing) return
    const surface = surfaceRef.current
    if (!surface) return
    // The guide follows the pen without a React render per move.
    const onMove = (event: PointerEvent) => {
      const guide = sectionGuideRef.current
      const point = pointFromEvent(event)
      if (!guide || !point) return
      guide.style.top = `${Math.max(0, Math.min(1, point.y)) * 100}%`
      guide.style.opacity = '1'
    }
    surface.addEventListener('pointermove', onMove)
    return () => surface.removeEventListener('pointermove', onMove)
  }, [pointFromEvent, sectionPlacing])

  const paperViewForPanRef = useRef(false)
  paperViewForPanRef.current = Boolean(paperView)
  const cancelFingerPanFling = useCallback(() => {
    if (fingerPanFlingRef.current) {
      window.cancelAnimationFrame(fingerPanFlingRef.current)
      fingerPanFlingRef.current = 0
    }
  }, [])
  // A coasting fling must not outlive the board: its frames would keep scrolling whatever sheet is under the old refs.
  useEffect(() => cancelFingerPanFling, [cancelFingerPanFling])
  const shiftSheetByFinger = useCallback((dx: number, dy: number) => {
    const paper = resolvePaperElement()
    const scroller = paper?.closest('.unified-note-view') as HTMLElement | null
    if (scroller) {
      const left = scroller.scrollLeft
      const top = scroller.scrollTop
      if (dx && !paperSidewaysPanHeld(scroller)) scroller.scrollLeft -= dx
      if (dy) scroller.scrollTop -= dy
      return { x: scroller.scrollLeft !== left, y: scroller.scrollTop !== top }
    }
    if (!paperViewForPanRef.current) {
      const current = viewPanRef.current
      setView({ pan: { x: current.x + dx, y: current.y + dy } })
      return { x: dx !== 0, y: dy !== 0 }
    }
    return { x: false, y: false }
  }, [resolvePaperElement, setView])
  const startFingerPanFling = useCallback((velocity: { vx: number; vy: number }) => {
    cancelFingerPanFling()
    if (velocity.vx === 0 && velocity.vy === 0) return
    let vx = velocity.vx
    let vy = velocity.vy
    let last = performance.now()
    const tick = (now: number) => {
      const step = stepFingerPanFling({ vx, vy }, now - last)
      last = now
      const moved = shiftSheetByFinger(step.dx, step.dy)
      vx = moved.x ? step.vx : 0
      vy = moved.y ? step.vy : 0
      if (step.done || (vx === 0 && vy === 0)) {
        fingerPanFlingRef.current = 0
        return
      }
      fingerPanFlingRef.current = window.requestAnimationFrame(tick)
    }
    fingerPanFlingRef.current = window.requestAnimationFrame(tick)
  }, [cancelFingerPanFling, shiftSheetByFinger])
  const releaseTabletPan = useCallback((pointerId: number, coast: boolean, now = performance.now()) => {
    const pan = tabletPanRef.current
    if (!pan || pan.pointerId !== pointerId) return false
    tabletPanRef.current = null
    if (pan.pointerType === 'touch') {
      lastFingerPanAtRef.current = now
      if (coast) startFingerPanFling(fingerPanReleaseVelocity(pan.samples, now))
    }
    return true
  }, [startFingerPanFling])
  const beginTabletPan = (
    pointerId: number,
    clientX: number,
    clientY: number,
    pointerType: string,
    now: number,
    stylusButton = false,
    buttons = 0,
  ) => {
    cancelFingerPanFling()
    tabletPanRef.current = {
      pointerId,
      x: clientX,
      y: clientY,
      pointerType,
      samples: [{ t: now, x: clientX, y: clientY }],
      stylusButton,
      tipDown: (buttons & PEN_TIP_MASK) !== 0,
      menu: false,
      lastAt: now,
    }
  }
  const dragSheetWithPointer = useCallback((pointerId: number, clientX: number, clientY: number, buttons?: number) => {
    const pan = tabletPanRef.current
    if (!pan || pan.pointerId !== pointerId) return false
    const now = performance.now()
    // Pan button held, then the tip: open the quick menu and freeze the sheet.
    if (quickMenuChordOnMove(pan, pointerId, buttons, now)) {
      pan.menu = true
      openPenQuickMenuRef.current(clientX, clientY, pointerId)
    }
    if (pan.menu) return true
    const dx = clientX - pan.x
    const dy = clientY - pan.y
    pan.x = clientX
    pan.y = clientY
    pan.samples = pushFingerPanSample(pan.samples, { t: now, x: clientX, y: clientY }, now)
    if (pan.pointerType === 'touch') lastFingerPanAtRef.current = now
    shiftSheetByFinger(dx, dy)
    return true
  }, [shiftSheetByFinger])
  const dragSheetWithPointerRef = useRef(dragSheetWithPointer)
  dragSheetWithPointerRef.current = dragSheetWithPointer

  useEffect(() => {
    if (tool !== 'laser' || (inline && !inputActive)) return undefined
    const laser = createLaserPointer(document.body, {
      getColor: () => laserColorById(laserColorIdRef.current).hex,
      onPaint: (globalThis as { __laserStats?: (ms: number, points: number) => void }).__laserStats,
    })
    laser.resize()
    const fingers = new Set<number>()
    const overSheet = (clientX: number, clientY: number) => {
      const hit = elementFromPointSafe(clientX, clientY)
      if (!(hit instanceof Element)) return false
      if (drawingChromeFromHit(hit)) return false
      const board = boardRef.current
      if (!board) return false
      const surface = hit.closest('.lw-canvas-surface, .lw-tablet-canvas')
      if (surface && board.contains(surface)) return true
      const paper = hit.closest('.unified-paper')
      return Boolean(paper && board.contains(hit) && paper.contains(board))
    }
    // The dot follows the pointer. The line is only the stroke while it is held down.
    const aim = (event: PointerEvent) => {
      if (event.pointerType === 'pen') {
        lastPenContactRef.current = performance.now()
        markPenContact(true)
      }
      if (event.pointerType === 'touch') {
        if (event.type === 'pointermove' && !fingers.has(event.pointerId)) return
        // A second finger is a pinch or a pan: the laser steps aside.
        if (fingers.size > 1) { laser.hide(); return }
      }
      // A held stroke keeps going over the toolbar or the margin; only the hover checks what is under the pointer.
      if (!laser.pressed && !overSheet(event.clientX, event.clientY)) {
        laser.hide()
        return
      }
      if (laser.pressed && event.type === 'pointermove' && event.pointerType === 'mouse' && event.buttons === 0) laser.release()
      let points: LaserPoint[] | undefined
      if (laser.pressed && event.type === 'pointermove' && typeof event.getCoalescedEvents === 'function') {
        const list = event.getCoalescedEvents()
        if (list.length > 1) points = list.map((item) => ({ x: item.clientX, y: item.clientY }))
      }
      laser.aim(event.clientX, event.clientY, points)
    }
    const press = (event: PointerEvent) => {
      if (event.pointerType === 'touch') fingers.add(event.pointerId)
      if (event.button !== 0 && event.pointerType !== 'pen') return
      if (fingers.size > 1) { laser.hide(); return }
      if (!overSheet(event.clientX, event.clientY)) return
      laser.press(event.clientX, event.clientY)
    }
    const release = (event: PointerEvent) => {
      if (event.pointerType === 'pen') markPenContact(false)
      fingers.delete(event.pointerId)
      if (laser.pressed) laser.release()
      // A finger or pen that lifts takes the dot with it; a mouse keeps pointing.
      if (event.pointerType === 'touch' || event.type === 'pointercancel') laser.hide()
    }
    const leave = () => {
      fingers.clear()
      if (laser.pressed) laser.release()
      laser.hide()
    }
    window.addEventListener('resize', laser.resize)
    window.addEventListener('pointermove', aim, { passive: true })
    window.addEventListener('pointerdown', press, { passive: true })
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    // The pen left its range or the mouse left the window: the dot goes. Moving between elements has a relatedTarget.
    const out = (event: PointerEvent) => { if (event.relatedTarget === null && !laser.pressed) laser.hide() }
    document.addEventListener('pointerout', out)
    window.addEventListener('blur', leave)
    return () => {
      document.removeEventListener('pointerout', out)
      laser.destroy()
      markPenContact(false)
      window.removeEventListener('resize', laser.resize)
      window.removeEventListener('pointermove', aim)
      window.removeEventListener('pointerdown', press)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      window.removeEventListener('blur', leave)
    }
  }, [inline, inputActive, markPenContact, tool])

  /**
   * Paper and section room around ink that lands with one tap: a figure at the edge was cut off until the next stroke.
   * Only what reaches past the sheet grows it. The margin a pen gets near an edge is for writing on, a figure is finished.
   */
  const makeRoomForPlaced = useCallback((strokes: readonly InkStroke[]) => {
    const extentOf = (stroke: InkStroke) => {
      const drawn = inkExtentOf(stroke)
      if (drawn) return drawn
      const line = strokePointBounds(stroke.points)
      const x = stroke.baseWidth / 2 / Math.max(1, sourceWidthRef.current)
      const y = stroke.baseWidth / 2 / Math.max(1, sourceHeightRef.current)
      return { minX: line.minX - x, minY: line.minY - y, maxX: line.maxX + x, maxY: line.maxY + y }
    }
    const box = () => {
      const all = strokes.map(extentOf)
      return {
        minX: Math.min(...all.map((extent) => extent.minX)), minY: Math.min(...all.map((extent) => extent.minY)),
        maxX: Math.max(...all.map((extent) => extent.maxX)), maxY: Math.max(...all.map((extent) => extent.maxY)),
      }
    }
    const over = (value: number) => value > 1 ? value : undefined
    // Far corner first, then the near one: the sheet can grow to the left too, and moves the ink along.
    const far = box()
    ensureWriteRoom(over(far.maxY), over(far.maxX))
    // To the left only by what sticks out: ensureWriteRoom adds the pen's margin, and that much more paper pushed pictures
    // on the right against the end of the writing column. Not up: growing there shifts ink and sections against the text.
    const near = box()
    if (near.minX < 0) ensureWriteRoom(undefined, near.minX + WRITE_MARGIN_X / Math.max(1, sourceWidthRef.current))
    const now = box()
    const corner = strokes[0].points[0]
    ensureSectionRoom({ ...strokes[0], points: [{ ...corner, y: Math.max(corner.y, now.minY) }, { ...corner, y: now.maxY }] })
  }, [ensureSectionRoom, ensureWriteRoom, inkExtentOf])

  /** Puts the point-canvas drawing on the page as plain ink lines centred on `center` (0–1 page coordinates). */
  const placePointDrawingAt = useCallback((center: StrokePoint) => {
    const drawing = pointDrawingRef.current
    if (pointDrawingIsEmpty(drawing) || !(sourceWidth > 0) || !(sourceHeight > 0)) return false
    const polylines = pointDrawingPolylines(drawing, { x: center.x * sourceWidth, y: center.y * sourceHeight }, figureSize)
    if (!polylines.length) return false
    const drawingInk = inkMode === 'drawing'
    const seed = strokeTextureSeed(performance.now())
    const strokes: InkStroke[] = polylines.map((line, index) => ({
      points: line.map((point, step) => ({
        x: point.x / sourceWidth,
        y: point.y / sourceHeight,
        t: center.t + step,
        pressure: 0.5,
        tiltX: 0,
        tiltY: 0,
        pointerType: center.pointerType || 'mouse',
      })),
      baseWidth: drawingInk ? artWidth : penWidth,
      pressureEnabled: false,
      color: drawingInk ? inkColorForBrush(artBrush, penColor, artColor) : penColor,
      purpose: 'art',
      brush: 'fineliner',
      colorEffect: drawingInk ? artEffect : 'solid',
      opacity: drawingInk ? artOpacity : 1,
      textureSeed: seed + index,
    }))
    const snapshot = snapshotStrokes(strokesRef.current)
    clearRecognitionScope()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    for (const stroke of strokes) {
      strokesRef.current.push(stroke)
      commitStrokeToCanvas(stroke)
    }
    pushInkUndoStep(undoRef.current, snapshot)
    endInkRedo()
    setTokens([])
    setCorrection('')
    setAutomaticResult(null)
    bumpInkRevision({ redrawCommitted: false, appendOnly: true, updateTranscript: false })
    setDirty(true)
    updateHistoryState()
    makeRoomForPlaced(strokes)
    scheduleRedraw()
    return true
  }, [artBrush, artColor, artEffect, artOpacity, artWidth, bumpInkRevision, clearRecognitionScope, closeMathCorrectionSession, closeMathSolverSelection, commitStrokeToCanvas, figureSize, inkMode, makeRoomForPlaced, penColor, penWidth, scheduleRedraw, setDirty, sourceHeight, sourceWidth, updateHistoryState])

  /** Test-only: a check sets `window.__inkDropTrace = []` and reads which guard ended a pointer-down without a stroke. Costs one property read. */
  const traceInkDrop = (reason: string): undefined => {
    const trace = (window as { __inkDropTrace?: string[] }).__inkDropTrace
    if (Array.isArray(trace)) trace.push(reason)
    return undefined
  }
  /**
   * A press that only taps (a stamp, a tap tool, a section header) never opens a stroke: the pointer session it
   * began is closed again here. `settle` also clears the gesture flag and, for a pen or finger, lets go of a focus
   * the canvas would otherwise keep (the section header leaves both alone).
   */
  const endTapPointerSession = useCallback((event: ReactPointerEvent<HTMLElement>, settle: boolean) => {
    if (settle) gestureChangedRef.current = false
    activePointerRef.current = null
    inkSessionRef.current = null
    pointerBoundsRef.current = null
    releasePointerCaptureSafe(event.currentTarget, event.pointerId)
    if (lastCapturedPointerIdRef.current === event.pointerId) lastCapturedPointerIdRef.current = null
    activePointerTargetRef.current = null
    if (settle && (event.pointerType === 'pen' || event.pointerType === 'touch')) {
      queueMicrotask(() => releaseStuckInputFocus(boardRef.current))
    }
  }, [])

  /** The ink a stamp takes: the marker brush in marker mode, the plain pen colour otherwise. */
  const stampInk = useCallback((): StampInk<InkEffect> => ({
    drawing: inkMode === 'drawing',
    penColor,
    brushColor: inkColorForBrush(artBrush, penColor, artColor),
    effect: artEffect,
    opacity: artOpacity,
  }), [artBrush, artColor, artEffect, artOpacity, inkMode, penColor])

  /** Puts a finished stamp stroke on the page as one undo step. */
  const commitStampStroke = useCallback((stroke: InkStroke) => {
    const snapshot = snapshotStrokes(strokesRef.current)
    clearRecognitionScope()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    strokesRef.current.push(stroke)
    commitStrokeToCanvas(stroke)
    pushInkUndoStep(undoRef.current, snapshot)
    endInkRedo()
    setTokens([])
    setCorrection('')
    setAutomaticResult(null)
    bumpInkRevision({ redrawCommitted: false, appendOnly: true, updateTranscript: false })
    setDirty(true)
    updateHistoryState()
    makeRoomForPlaced([stroke])
  }, [bumpInkRevision, clearRecognitionScope, closeMathCorrectionSession, closeMathSolverSelection, commitStrokeToCanvas, makeRoomForPlaced, setDirty, updateHistoryState])

  /** The next press of the tip draws a stroke: no eraser, lasso, stamp or anything else that is placed. */
  plainPenRef.current = () => tool === 'pen' && !selectionMode && !sectionPlacing && !tapToolRef.current
    && !graphPanelOpenRef.current && !figureLibraryOpen && !(inkMode === 'drawing' && activeArtSymbol)

  /** The stroke the tip begins now, without a point yet. */
  const newStrokeRef = useRef<(pointerId: number) => InkStroke>(null as unknown as (pointerId: number) => InkStroke)
  newStrokeRef.current = (pointerId) => ({
    ...(inkMode === 'drawing' ? {
      points: [],
      baseWidth: artWidth,
      pressureEnabled: settings.pressureEnabled && activeArtBrush.pressure,
      color: inkColorForBrush(artBrush, penColor, artColor),
      purpose: 'art' as const,
      brush: artBrush,
      colorEffect: artEffect,
      opacity: artOpacity,
      keepColor: (artBrush === 'marker' || artBrush === 'highlighter') && markerKeepColor ? true : undefined,
      textureSeed: strokeTextureSeed(performance.now(), pointerId),
    } : {
      points: [],
      baseWidth: penWidth,
      pressureEnabled: settings.pressureEnabled,
      color: penColor,
      purpose: 'handwriting' as const,
      brush: 'fineliner' as const,
      colorEffect: 'solid' as const,
      opacity: 1,
    }),
    // Konstruktionsmodus: the stroke is a helper line in the construction colour.
    ...(draftingSettingsRef.current.constructionMode ? constructionStrokeFields() : {}),
  })

  // From the render on the screen: the handle keeps older values.
  leaveRef.current = () => {
    const paper = resolvePaperElement()
    if (!inline || !inputActive || !paper || inkLoadFailedRef.current) return null
    const scroller = paper.closest('.unified-note-view')
    const isPdf = paper.classList.contains('is-pdf-note')
    // The pages of a PDF are as wide as the window lets them: only the stored size of its sheet stays what it is.
    const stored = isPdf && inkReadyRef.current && !inkHydratingRef.current && !inkLoadPendingRef.current
    const [rotation, plain] = [viewRotationRef.current, plainPenRef.current()]
    // Placed pictures move by themselves when paper is added on the left or above, on the screen only.
    const pictures = Number(paper.dataset.worksheetCount ?? 0) > 0 || paper.classList.contains('has-worksheet')
    let source = storedFrame()
    const look = () => {
      if (!paper.isConnected) return null
      const surface = readOriginSurface(paper)
      const view = scroller?.getBoundingClientRect()
      const box = { left: surface.left, top: surface.top, right: surface.left + surface.width, bottom: surface.top + surface.height }
      const frame = stored ? storedFrame() : inkFrame()
      source = storedFrame()
      return {
        area: view ? { left: view.left, top: view.top, right: view.right, bottom: view.bottom } : box,
        stroke: (gesture: KeptGesture) => strokeOf(gesture, surface, frame),
      }
    }
    const strokeOf = (gesture: KeptGesture, surface: ReturnType<typeof readOriginSurface>, frame: InkFrame) => {
      const points = gesture.events.flatMap(({ event, coalesced }) => (event.type === 'pointercancel' ? [] : coalesced.length ? coalesced : [event])).flatMap((sample) => {
        const point = mapClientToSheet(sample, surface, rotation)
        const hit = isPdf ? pdfOverlayPointFromClient(sample.clientX, sample.clientY, surface) : null
        return point ? [hit ? { ...point, x: hit.x, y: hit.y } : point] : []
      })
      // The lift has no pressure of its own.
      const last = gesture.events.at(-1)?.event.type
      // Beside the sheet the page grows for it (`join`), as on an open board. That of a PDF does not, nor one that is as large as pages get.
      const box = boxOfStrokes([{ points }])
      const room = isPdf ? null : roomFor([{ points }], frame)
      const beside = isPdf ? box.right < 0 || box.left > 1 || box.bottom < 0 || box.top > 1 : room !== null && (room.w > MAX_SOURCE_WIDTH || room.h > MAX_SOURCE_HEIGHT)
      if (points.length > 1 && last === 'pointerup') points[points.length - 1].pressure = points[points.length - 2].pressure
      return points.length ? { stroke: { ...newStrokeRef.current(gesture.pointerId), points }, frame, ...(stored ? { stored } : {}), ...(beside ? { beside } : {}), ...(inkMode === 'writing' && last !== 'pointercancel' ? { mayErase: true } : {}) } : null
    }
    return {
      look,
      // In the order of `handlePointerDown`.
      takes: (event) => {
        const now = performance.now()
        if (event.pointerType === 'touch' && (isPenNearPalmWindow(lastPenNearRef.current, now) || isPalmBesidePause(pausedInkRef.current?.pointer, event, now))) return 'none'
        if (stickyPanRef.current && event.button === 0 && event.pointerType !== 'touch') return 'pan'
        const button = tabletButtonIdentityFromPointer(event, event.pointerType === 'pen')
        const action = event.pointerType === 'pen' && penEraserHeldFor(penEraserHoldRef.current, event.pointerId) ? 'eraser' : tabletButtonActionFromPointer(effectiveButtonsRef.current, event, true)
        if (!button && event.button !== 0 && event.pointerType !== 'pen') return 'pass'
        if (button && action === 'os') return 'pass'
        if (action === 'eraser' || (button && action !== 'ink')) return 'none'
        if (!button && shouldRejectNonPenInk(effectivePointerType(event), settings.penOnly)) return 'pass'
        if (!plain || shouldIgnoreUnmappedPointerAfterPen(event.pointerType, lastPenContactRef.current, now, Boolean(button))) return 'none'
        // As in `handlePointerDown`: the handwriting under this name belongs to the PDF or another note.
        if (inkRefused(notePath)) return 'none'
        // For the hand beside it: the board that comes does not know of this pen.
        if (event.pointerType === 'pen') lastPenContactRef.current = lastPenNearRef.current = now
        return 'ink'
      },
      pan: (dx, dy) => { scroller?.scrollBy(-dx, -dy) },
      page: () => {
        const refs = [strokesRef, undoRef, redoRef] as const
        const [strokes, undo, redo] = refs.map((ref) => ref.current)
        for (const ref of refs) ref.current = []
        try { return drawingPayloadRef.current() } finally { strokesRef.current = strokes as InkStroke[]; undoRef.current = undo as InkStroke[][]; redoRef.current = redo as InkStroke[][] }
      },
      join: (item, marksFollow, mayGrow) => {
        // Whatever keeps its own saves from the file: a stroke taken here would be in none.
        if (!inkReadyRef.current || inkPendingRef.current || inkLoadBlocksSave() || heldRef.current || handedOverRef.current || insertStep.running || exportingCanvasRef.current) return null
        const late = {
          // Its last save can still be on its way, and may have the stroke already.
          save: async () => { await saveQueueRef.current.catch(() => undefined); if (dirtyRef.current) await saveLatestRef.current() },
          handOn: () => {
            if (mountedRef.current || !dirtyRef.current) return
            onUnsavedInkRef.current?.(drawingPayloadRef.current(), 'failed')
            dirtyRef.current = false
          },
          gone: () => !mountedRef.current,
        }
        if (mountedRef.current && paper.isConnected) {
          joinCarriedInkRef.current([item])
          return late
        }
        // No sheet to measure any more. The ink of a PDF whose pages were not measured yet is still where the file has it.
        if ((viewGrownRef.current && !marksFollow) || (isPdf && pdfSavedInkRef.current)) return null
        const now = storedFrame()
        const { frame } = item
        const sheet = { w: frame.w * now.w / source.w, h: frame.h * now.h / source.h, ox: now.ox * frame.w / source.w, oy: now.oy * frame.h / source.h }
        const { strokes, steps } = withCarriedInk(strokesRef.current, [item], sheet, false, now, scribbledOver)
        const page = sheetPx()
        const before = new Set(strokesRef.current)
        const room = isPdf ? null : roomFor(strokes.filter((stroke) => !before.has(stroke)), { w: page.width, h: page.height }, { x: WRITE_MARGIN_X, y: WRITE_MARGIN_Y })
        if (room && (!mayGrow || (pictures && (room.padX || room.padY)))) return null
        for (const step of steps) pushInkUndoStep(undoRef.current, step)
        redoRef.current = []
        strokesRef.current = strokes
        transcriptNeedsFullRebuildRef.current = true
        inkRevisionRef.current += 1
        revisionRef.current += 1
        dirtyRef.current = true
        // The user drew it: without this the save has nothing to write once the file is another's (`saveDrawing`), and the stroke is gone.
        pageEditedRef.current = true
        if (!room) return late
        // As `setPageExtent` does it, for a page that is on no screen any more.
        const to = { width: Math.min(MAX_SOURCE_WIDTH, room.w), height: Math.min(MAX_SOURCE_HEIGHT, room.h), padX: room.padX, padY: room.padY }
        forEachTrackedPoint((point) => {
          point.x = (point.x * page.width + to.padX) / to.width
          point.y = (point.y * page.height + to.padY) / to.height
        })
        if (to.padX) keepHiddenSectionInkOnPage(sectionsRef.current, to.padX)
        if (to.width !== page.width) keepSectionEdgesOnPage(sectionsRef.current, { prev: page.width, next: to.width, pad: to.padX })
        sourceWidthRef.current = to.width
        sourceHeightRef.current = to.height
        sourceOriginXRef.current += to.padX
        sourceOriginYRef.current += to.padY
        paintedLayoutRef.current = { w: to.width, h: to.height }
        return { ...late, grown: { from: page, to } }
      },
    }
  }

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    // A packed page is still restoring strokes or painting its first slice.
    // An eraser on that partial model would delete ink the pointer never touched.
    // A page that could not be read stays read-only: strokes drawn on the
    // empty board would replace the ink the note still holds.
    traceInkDrop('down')
    if (overlayInert(inline, inputActive) || !overlayHitEnabled(inputActive)) return traceInkDrop('overlay-inert')
    if (hitTestChrome(event.clientX, event.clientY)) return traceInkDrop('chrome')
    if (inkLoadFailedRef.current) traceInkDrop('load-failed')
    if (inkLoadFailedRef.current) {
      // Said once per press, not silently dropped.
      setNotice({ kind: 'error', text: 'Die gespeicherte Zeichnung konnte nicht gelesen werden.' })
      return
    }
    // An export borrows the live sheet and puts the saved model back when it is done, and that would drop a stroke started
    // meanwhile. The preview of a note is made like that while FaNotes is in the background, where a pen can still write.
    const borrowed = exportingCanvasRef.current || restoringCanvasRef.current
    if (borrowed || !inkReadyRef.current) {
      traceInkDrop(borrowed ? 'sheet-borrowed' : 'ink-not-ready')
      const pointerType = event.pointerType
      if (borrowed) {
        // Only a plain pen stroke is made up for: an eraser, a lasso or a stamp a moment later would meet a page the hand has gone on from.
        const erases = pointerType === 'pen' && penEraserHeldFor(penEraserHoldRef.current, event.pointerId)
        const button = tabletButtonIdentityFromPointer(event.nativeEvent, pointerType === 'pen')
        if (erases || !plainPenRef.current() || (button && tabletButtonActionFromPointer(effectiveButtonsRef.current, event.nativeEvent, true) !== 'ink')) {
          if (event.cancelable) event.preventDefault()
          return
        }
      }
      // Keep a pen or mouse stroke and replay it when the page is ready.
      const kept = pendingInkPointerRef.current
      if ((pointerType === 'pen' || pointerType === 'mouse') && !kept.some((gesture) => !gesture.ended) && kept.length < 500 && (pointerType === 'pen' || event.button === 0)) {
        kept.push(Object.assign(keepGesture(event.nativeEvent), { target: event.currentTarget, plainPen: borrowed }))
        if (tool === 'pen') lastPenStroke.at = event.timeStamp
        // The host guards note switches and the window close with its dirty flag: a buffered stroke is unsaved ink.
        onDirtyChangeRef.current?.(true)
        // A picture that takes long, or never ends, gives the sheet back.
        const giveBack = giveSheetBackRef.current
        if (borrowed) window.setTimeout(() => { if (giveSheetBackRef.current === giveBack) giveBack() }, SHEET_PRESS_WAIT_MS)
      }
      return
    }
    // The page just became ready and the strokes kept meanwhile wait for the next task: they go first. Replayed later, they
    // would meet this stroke under way: lost, or their points joined to it.
    if (pendingInkPointerRef.current.length) flushPendingInkRef.current()
    settleLoadedPdfInkRef.current()
    // The arrow of a collapsible block under the sheet opens or closes it, with a mouse press or a finger tap (never
    // the stylus, which inks). A mouse press starts no stroke; a finger keeps its pan and toggles on a short, still lift.
    if (event.pointerType !== 'pen') {
      const arrow = detailsArrowAt(event.clientX, event.clientY)
      if (arrow) {
        const details = arrow.parentElement as HTMLDetailsElement
        const downAt = { x: event.clientX, y: event.clientY, time: performance.now(), id: event.pointerId }
        if (event.pointerType === 'mouse') {
          if (event.button !== 0) return
          event.preventDefault()
          details.open = !details.open
          return
        }
        watchPointerLift(window, downAt.id, (up) => {
          if (Math.hypot(up.clientX - downAt.x, up.clientY - downAt.y) < 10 && performance.now() - downAt.time < 500 && details.isConnected) details.open = !details.open
        })
      }
    }
    // Picking points for "through two points": a tap marks a point, it never inks or selects.
    if (draftingPickRef.current && handleDraftingPick(event)) return
    // A pen-down on the body of a ruler or set square never inks: the body is a handle.
    if (toolBodyUnderPointerRef.current(event.nativeEvent)) return traceInkDrop('tool-body')
    // Palm rejection while the pen hovers in range: the hand lands before the tip does.
    // The same beside a pen that rests in silence: its stroke is ended for now, but the tip is still on the sheet.
    if (event.pointerType === 'touch' && (isPenNearPalmWindow(lastPenNearRef.current, performance.now())
      || isPalmBesidePause(pausedInkRef.current?.pointer, event, performance.now()))) {
      if (event.cancelable) event.preventDefault()
      return
    }
    setArtPanelOpen(false)
    // A new contact stops a coasting finger pan. The mouse event a touch lift
    // synthesizes must not, or the coast would die in the same gesture.
    if (!(event.pointerType === 'mouse' && performance.now() - lastFingerPanAtRef.current < 500)) cancelFingerPanFling()
    const now = performance.now()
    // "Pan mode" bound to a pen button: the next contacts move the sheet instead of inking.
    if (stickyPanRef.current && event.button === 0 && (event.pointerType === 'pen' || event.pointerType === 'mouse')) {
      event.preventDefault()
      beginTabletPan(event.pointerId, event.clientX, event.clientY, event.pointerType, now)
      return
    }
    if (quickMenuChordOnDown(tabletPanRef.current, event.nativeEvent, now)) {
      // The tip arrived as its own pointer while a mouse-labelled pan button is held.
      event.preventDefault()
      const pan = tabletPanRef.current
      if (pan) pan.menu = true
      openPenQuickMenuRef.current(event.clientX, event.clientY, event.pointerId)
      return
    }
    if (event.pointerType === 'pen') tabletPanRef.current = null
    const asStylus = event.pointerType === 'pen' || (
      lastPenContactRef.current > 0 && now - lastPenContactRef.current < POST_PEN_IGNORE_MS
    )
    const buttonIdentity = tabletButtonIdentityFromPointer(event.nativeEvent, asStylus)
    // A still-held eraser button wins even when the sample dropped its bit.
    const buttonAction = event.pointerType === 'pen' && penEraserHeldFor(penEraserHoldRef.current, event.pointerId)
      ? 'eraser'
      : tabletButtonActionFromPointer(effectiveButtonsRef.current, event.nativeEvent, asStylus)
    if (!buttonIdentity && event.button !== 0 && event.pointerType !== 'pen') return traceInkDrop('button')
    if (buttonIdentity && buttonAction === 'os') return
    // Command actions (tool.*, construction.*, ...) run from the bindings runtime on the press itself; here they only must not ink.
    if (buttonIdentity && (buttonAction === 'none' || buttonAction === 'undo' || buttonAction === 'redo' || buttonAction === 'pan' || isCommandAction(buttonAction))) {
      event.preventDefault()
      if (buttonAction === 'undo') undoNowRef.current()
      if (buttonAction === 'redo') redoNowRef.current()
      if (buttonAction === 'pan') {
        beginTabletPan(event.pointerId, event.clientX, event.clientY, event.pointerType, now, true, event.buttons)
        activePointerRef.current = event.pointerId
        if (event.pointerType === 'pen') {
          lastPenContactRef.current = now
          markPenContact(true)
        }
      }
      return
    }
    // Pen-only (Windows palm / resting hand): finger, mouse and trackpad do not ink.
    // A finger pans the sheet. A palm during the pen, or just after it, does not.
    // Mapped stylus/pad buttons still run even if Chromium labelled them `mouse`.
    if (!buttonIdentity && shouldRejectNonPenInk(effectivePointerType(event.nativeEvent), settings.penOnly)) {
      // A mouse laser still aims when pen-only is on. A finger keeps panning.
      if (!(tool === 'laser' && event.pointerType === 'mouse')) {
        if (shouldFingerPanInPenOnly({
          pointerType: event.pointerType,
          penOnly: settings.penOnly,
          penDown: inkSessionRef.current?.pointerType === 'pen' && activePointerRef.current !== null,
          lastPenAt: lastPenContactRef.current,
          now,
        })) {
          if (event.cancelable) event.preventDefault()
          beginTabletPan(event.pointerId, event.clientX, event.clientY, event.pointerType, now)
        }
        return
      }
    }
    if (tool === 'laser') {
      if (event.cancelable) event.preventDefault()
      if (event.pointerType === 'pen') {
        lastPenContactRef.current = now
        markPenContact(true)
      }
      return
    }
    // The app writes this page: only a plain pen stroke can be carried to the board that comes next, anything else does nothing.
    // The same on that board until its sheet stands still: an eraser would meet the ink beside where it is shown.
    if ((heldRef.current || insertStep.running) && (buttonAction === 'eraser' || !plainPenRef.current())) {
      if (event.cancelable) event.preventDefault()
      return traceInkDrop('held')
    }
    // The handwriting under this name belongs to the PDF or the other note: not one stroke is started.
    if (inkRefused(notePath)) {
      if (event.cancelable) event.preventDefault()
      return traceInkDrop('famd-owner')
    }
    if (activePointerRef.current !== null) {
      if (activePointerRef.current === event.pointerId) return traceInkDrop('same-active-pointer')
      if (!shouldAllowNewInkPointer(inkSessionRef.current, event, now)) return traceInkDrop('cross-pointer')
      forceEndActivePointerRef.current('cross-device')
    }
    if (shouldIgnoreUnmappedPointerAfterPen(event.pointerType, lastPenContactRef.current, now, Boolean(buttonIdentity))) return traceInkDrop('after-pen')
    if (event.pointerType === 'pen') {
      lastPenContactRef.current = now
      markPenContact(true)
    }
    inkSessionRef.current = inkPointerSessionFromSample(event.nativeEvent, now)
    event.preventDefault()
    // User input always wins over cooperative background transcription.
    contextualLearningRunRef.current += 1
    lastPointerTypeRef.current = event.pointerType || 'mouse'
    // Prefer board focus over canvas focus so keyboard shortcuts still work
    // without trapping Wayland/Hyprland keyboard grab on the canvas element.
    boardRef.current?.focus({ preventScroll: true })
    activePointerTargetRef.current = event.currentTarget
    // Never capture in the inline note: the surface already covers the sheet,
    // and leftover capture retargets ribbon/tab clicks back onto the paper.
    // Standalone mouse drawing still captures so a drag can leave the canvas.
    // Pen/touch must never capture — Hyprland/Wayland often never releases it.
    if (!inline && event.pointerType === 'mouse') {
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
        lastCapturedPointerIdRef.current = event.pointerId
      } catch {
        lastCapturedPointerIdRef.current = null
      }
    } else {
      lastCapturedPointerIdRef.current = null
    }
    activePointerRef.current = event.pointerId
    const pointerRect = event.currentTarget.getBoundingClientRect()
    pointerBoundsRef.current = {
      left: pointerRect.left,
      top: pointerRect.top,
      width: pointerRect.width,
      height: pointerRect.height,
    }
    const canvas = canvasRef.current
    const originEl = (inline
      ? (canvas?.closest('.unified-paper') as HTMLElement | null)
      : null) ?? canvas
    const surface = originEl ? readOriginSurface(originEl) : null
    const start = resolveInkPointerDown(event.nativeEvent, surface, viewRotationRef.current)
    if (!start.openStroke) {
      activePointerRef.current = null
      inkSessionRef.current = null
      pointerBoundsRef.current = null
      lastCapturedPointerIdRef.current = null
      return
    }
    if (!canvasPixelSizeRef.current.width) redraw(true)
    // Ghost 0,0 downs stay session-open so the next real sample can start the stroke.
    const firstPoint = start.commitFirst ? pointFromEvent(event.nativeEvent) : null
    const pointerEraser = buttonAction === 'eraser'
    // Drawing onto a locked layer adds nothing (the layer is locked for ink, not only for eraser and lasso).
    if (tool === 'pen' && !pointerEraser && draftingSettingsRef.current.constructionMode && activeLayerLocked()) {
      refuseLockedLayer()
      gestureChangedRef.current = false
      activePointerRef.current = null
      inkSessionRef.current = null
      pointerBoundsRef.current = null
      releasePointerCaptureSafe(event.currentTarget, event.pointerId)
      if (lastCapturedPointerIdRef.current === event.pointerId) lastCapturedPointerIdRef.current = null
      activePointerTargetRef.current = null
      return
    }
    const pendingTap = pendingSolverTapRef.current
    if (pendingTap) {
      const elapsed = performance.now() - pendingTap.at
      const distance = firstPoint
        ? Math.hypot(
          (firstPoint.x - pendingTap.point.x) * sourceWidth,
          (firstPoint.y - pendingTap.point.y) * sourceHeight,
        )
        : Number.POSITIVE_INFINITY
      if (firstPoint && mathSolverEnabled && inkMode === 'writing' && !pointerEraser && tool === 'pen' && elapsed <= 430 && distance <= 34) {
        window.clearTimeout(pendingTap.timer)
        pendingSolverTapRef.current = null
        solverDoubleTapPointRef.current = firstPoint
        gestureToolRef.current = 'pen'
        activeStrokeRef.current = null
        clearRecognitionScope()
        closeConversion()
        return
      }
      commitPendingSolverTap()
    }
    if (selectionMode && !pointerEraser) {
      if (!firstPoint) return
      selectionStartRef.current = firstPoint
      recognitionStrokesRef.current = null
      if (selectionPurpose === 'edit') {
        selectionLoopRef.current = [{ x: firstPoint.x, y: firstPoint.y }]
        setSelectionLoop(selectionLoopRef.current)
        setSelectionRect(null)
      } else {
        selectionLoopRef.current = null
        setSelectionLoop([])
        setSelectionRect({ x: firstPoint.x, y: firstPoint.y, width: 0, height: 0 })
      }
      return
    }
    if (tool === 'select' && !pointerEraser) {
      if (!firstPoint) return
      restoreUnmovedSelection()
      selectionStartRef.current = firstPoint
      recognitionStrokesRef.current = null
      selectionLoopRef.current = [{ x: firstPoint.x, y: firstPoint.y }]
      setSelectionLoop(selectionLoopRef.current)
      setSelectionMode(true)
      setSelectionPurpose('edit')
      setSelectionRect(null)
      return
    }
    if (sectionPlacing) {
      // One tap places the header; the pointer session ends here, no stroke opens.
      endTapPointerSession(event, false)
      if (firstPoint) {
        const placing = sectionPlacing
        setSectionPlacing(null)
        if (placing === 'subsection') insertSubsectionAt(firstPoint.y)
        else insertSectionAt(firstPoint.y)
      }
      return
    }
    if (firstPoint && tapToolRef.current && tool === 'pen' && !pointerEraser && tapActionRef.current(firstPoint, event.pointerId)) {
      // A tap action never opens a stroke: the pointer session ends here.
      endTapPointerSession(event, true)
      return
    }
    if (firstPoint && graphPanelOpenRef.current && tool === 'pen' && !pointerEraser && !figureLibraryOpen) {
      const stamp = graphPlaceRef.current
      if (stamp) {
        commitStampStroke({
          ...stampStrokeBase(firstPoint, figureSize, stampInk(), strokeTextureSeed(performance.now(), event.pointerId)),
          graphExpression: stamp.expression,
          graphXMin: stamp.xMin,
          graphXMax: stamp.xMax,
          graphPaths: stamp.paths.slice(),
          figureLineWidth: clampFigureLineWidth(figureLineWidth, figureLineWidthForSize(figureSize)),
          symbolRotation: 0,
        })
      }
      endTapPointerSession(event, true)
      if (stamp) scheduleRedraw()
      return
    }
    if (firstPoint && figureLibraryOpen && figureGroup === 'points' && tool === 'pen' && !pointerEraser) {
      // A tap on the page places the point drawing. With nothing drawn yet the tap does nothing,
      // so a stray tap while picking dots never leaves a dot of ink behind.
      placePointDrawingAt(firstPoint)
      endTapPointerSession(event, true)
      return
    }
    if (firstPoint && figureLibraryOpen && isMathFigureId(figureId) && tool === 'pen' && !pointerEraser) {
      commitStampStroke({
        ...stampStrokeBase(firstPoint, figureSize, stampInk(), strokeTextureSeed(performance.now(), event.pointerId)),
        figureId,
        figureParams: { ...figureParams },
        figureLineWidth: clampFigureLineWidth(figureLineWidth, figureLineWidthForSize(figureSize)),
        figurePaths: mathFigurePaths(figureId, figureParams),
        symbolRotation: figureRotation,
      })
      endTapPointerSession(event, true)
      scheduleRedraw()
      return
    }
    if (firstPoint && inkMode === 'drawing' && tool === 'pen' && !pointerEraser && activeArtSymbol) {
      commitStampStroke({
        ...stampStrokeBase(firstPoint, artSymbolSize, stampInk(), strokeTextureSeed(performance.now(), event.pointerId)),
        symbolId: activeArtSymbol.id,
        symbolRotation: artSymbolRotation,
      })
      endTapPointerSession(event, true)
      scheduleRedraw()
      return
    }
    clearRecognitionScope()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    clearShapeDwellTimer()
    shapeSnappedRef.current = false
    lineFollowRef.current = null
    penDownRef.current = null
    tidiedRawRef.current = null
    shapeLastMoveAtRef.current = performance.now()
    heldRawRef.current = null
    resumedInkRef.current = null
    beforeGestureRef.current = snapshotStrokes(strokesRef.current)
    gestureChangedRef.current = false
    eraserAnchorRef.current = null
    gestureToolRef.current = pointerEraser ? 'eraser' : tool
    buttonEraserGestureRef.current = pointerEraser
    if (gestureToolRef.current === 'pen') {
      lastPenStroke.at = event.timeStamp
      activeRenderedPointCountRef.current = 0
      activeStrokeRef.current = newStrokeRef.current(event.pointerId)
      if (insertStep.running || insertStep.unmeasured) insertStep.drawn.add(activeStrokeRef.current)
      if (!insertStep.running) stepInkRef.current.clear()
      else if (originEl) stepInkRef.current.set(activeStrokeRef.current, { w: originEl.offsetWidth, h: originEl.offsetHeight })
      // The live slice has to sit under the visible sheet before the first
      // sample paints; a scroll since the last plan may have left it behind.
      syncInkWindow()
    }
    appendPointerEvent(event.nativeEvent)
  // inputActive is a dependency: a board mounted inert (keyboard mode showing
  // saved ink) kept a handler that still saw inputActive=false after the pen
  // turned on, and every pen-down was refused until an unrelated grow rebuilt it.
  }, [activeArtBrush.pressure, activeArtSymbol, appendPointerEvent, artBrush, artColor, artEffect, artOpacity, artSymbolRotation, artSymbolSize, artWidth, bumpInkRevision, cancelFingerPanFling, clearRecognitionScope, clearShapeDwellTimer, closeConversion, closeMathCorrectionSession, closeMathSolverSelection, commitPendingSolverTap, commitStampStroke, commitStrokeToCanvas, endTapPointerSession, figureGroup, figureId, figureLibraryOpen, figureLineWidth, figureParams, figureRotation, figureSize, inkMode, inline, inputActive, insertSectionAt, insertSubsectionAt, markPenContact, notePath, markerKeepColor, mathSolverEnabled, penColor, penWidth, placePointDrawingAt, pointFromEvent, readOriginSurface, redraw, restoreUnmovedSelection, scheduleRedraw, sectionPlacing, selectionMode, selectionPurpose, setDirty, settings.penOnly, settings.pressureEnabled, settings.tabletButtons, sourceHeight, sourceWidth, stampInk, syncInkWindow, tool, updateHistoryState])

  /** The tip moves on after the silence guard ended its stroke: that stroke goes on, or a new one starts here. Nothing is dropped. */
  const resumePausedInk = (event: ReactPointerEvent<HTMLElement>) => {
    const paused = pausedInkRef.current
    // A finger that draws since then makes room: the pen has been on the sheet all along.
    const finger = activePointerRef.current !== null && paused?.pointer.pointerType === 'pen' && inkSessionRef.current?.pointerType === 'touch'
    if (!paused || (activePointerRef.current !== null && !finger)) return
    const next = inkAfterPause(paused.pointer, event.nativeEvent)
    if (next !== 'resume' && next !== 'fresh') return
    if (finger) forceEndActivePointerRef.current('cross-device')
    pausedInkRef.current = null
    const { stroke } = paused
    // A dot still in its double-tap window is not on the page yet.
    const tap = pendingSolverTapRef.current && pendingSolverTapRef.current.stroke === stroke ? pendingSolverTapRef.current : null
    const untouched = stroke !== null && (tap !== null || (strokesRef.current.at(-1) === stroke && undoRef.current.at(-1) === paused.undoTop))
    if (next === 'fresh' || !untouched || heldRef.current || insertStep.running || insertStep.unmeasured) {
      const down = new Proxy(event.nativeEvent, {
        get: (native, key) => {
          if (key === 'type') return 'pointerdown'
          if (key === 'button') return 0
          const value = Reflect.get(native, key, native) as unknown
          return typeof value === 'function' ? value.bind(native) : value
        },
      })
      const target = event.currentTarget
      handlePointerDown(new Proxy(event, {
        get: (source, key) => {
          if (key === 'nativeEvent') return down
          if (key === 'currentTarget') return target
          if (key === 'type' || key === 'button') return Reflect.get(down, key) as unknown
          const value = Reflect.get(source, key, source) as unknown
          return typeof value === 'function' ? value.bind(source) : value
        },
      }))
      return
    }
    const now = performance.now()
    if (tap) {
      window.clearTimeout(tap.timer)
      pendingSolverTapRef.current = null
      beforeGestureRef.current = tap.snapshot
    } else {
      beforeGestureRef.current = snapshotStrokes(strokesRef.current).slice(0, -1)
      undoRef.current.length -= paused.undoSteps
      resumedInkRef.current = stroke
    }
    activeStrokeRef.current = { ...stroke, points: stroke.points.map((point) => ({ ...point })) }
    activeRenderedPointCountRef.current = 0
    gestureToolRef.current = 'pen'
    buttonEraserGestureRef.current = false
    gestureChangedRef.current = true
    shapeSnappedRef.current = paused.snapped
    lineFollowRef.current = paused.lineFollow
    tidiedRawRef.current = paused.tidiedRaw
    heldRawRef.current = paused.heldRaw
    shapeLastMoveAtRef.current = paused.lastMoveAt
    draftingLockRef.current = paused.draftingLock
    inkSessionRef.current = inkPointerSessionFromSample(event.nativeEvent, now)
    lastPointerTypeRef.current = event.pointerType || 'mouse'
    activePointerTargetRef.current = event.currentTarget
    activePointerRef.current = event.pointerId
    const box = event.currentTarget.getBoundingClientRect()
    pointerBoundsRef.current = { left: box.left, top: box.top, width: box.width, height: box.height }
    syncInkWindow()
  }
  const resumePausedInkRef = useRef(resumePausedInk)
  resumePausedInkRef.current = resumePausedInk

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    // Only the buffered pen or mouse is held back: a finger (pan, palm) or another pointer keeps working.
    if (pendingInkPointerRef.current.some((gesture) => gesture.pointerId === event.pointerId)) return
    if (dragSheetWithPointer(event.pointerId, event.clientX, event.clientY, event.buttons)) {
      if (event.cancelable) event.preventDefault()
      return
    }
    if (shouldRejectNonPenInkMove(
      effectivePointerType(event.nativeEvent),
      settings.penOnly,
      activePointerRef.current === event.pointerId,
    )) return
    if (
      activePointerRef.current === null
      && event.pointerType === 'pen'
      && penEraserHeldFor(penEraserHoldRef.current, event.pointerId)
    ) {
      // Chromium sends no new pointerdown while a pen button stays pressed:
      // touching down again or hovering in with the eraser button held only
      // moves. Re-open the button erase here instead of ignoring the pen.
      handlePointerDown(event)
      return
    }
    if (midpointARef.current) midpointHoverRef.current(event.nativeEvent)
    if (pausedInkRef.current) resumePausedInkRef.current(event)
    if (activePointerRef.current !== event.pointerId) return
    const now = performance.now()
    const heldEraser = buttonEraserGestureRef.current && penEraserHeldFor(penEraserHoldRef.current, event.pointerId)
    // End only when the helper says so — not because a few seconds elapsed
    // or Linux Wacom sent pressure 0 while the tip button is still down.
    // A held eraser button keeps erasing through lifts and hover.
    if (!heldEraser && shouldHardEndInkPointerSession(inkSessionRef.current, now, event.nativeEvent)) {
      forceEndActivePointerRef.current('watchdog', event.nativeEvent)
      return
    }
    if (inkSessionRef.current) {
      inkSessionRef.current = touchInkPointerSession(inkSessionRef.current, event.nativeEvent, now)
      if (heldEraser) inkSessionRef.current = { ...inkSessionRef.current, lastContactAt: now }
    }
    event.preventDefault()
    if (selectionLoopRef.current) {
      const samples = event.nativeEvent.getCoalescedEvents?.() ?? [event.nativeEvent]
      for (const sample of samples) {
        const next = pointFromEvent(sample)
        const loop: LassoPoint[] | null = selectionLoopRef.current
        if (!next || !loop) continue
        const extended = appendLoopPoint(loop, next)
        if (extended === loop) continue
        selectionLoopRef.current = extended
        setSelectionLoop(extended)
      }
      return
    }
    if (selectionStartRef.current) {
      const next = pointFromEvent(event.nativeEvent)
      if (next) setSelectionRect(selectionBetween(selectionStartRef.current, next))
      return
    }
    if (event.pointerType === 'pen') {
      lastPenContactRef.current = performance.now()
      markPenContact(true)
    }
    const events = event.nativeEvent.getCoalescedEvents?.() ?? [event.nativeEvent]
    if (gestureToolRef.current === 'eraser') {
      eraseAt(events.map((event, index) => pointFromEvent(event, index > 0)).filter((point): point is StrokePoint => Boolean(point)))
    } else {
      for (const sample of events) appendPointerEvent(sample, true)
      const predicted = event.nativeEvent.getPredictedEvents?.() ?? []
      if (activeStrokeRef.current && !paintActiveStrokeNow(predicted)) scheduleRedraw()
      // Grow the page ahead of the pen so writing never hits a hard bottom edge.
      const latest = activeStrokeRef.current?.points.at(-1)
      if (latest) {
        ensureWriteRoom(latest.y, latest.x)
        if (liveNoteRef.current) reportLivePen(latest)
      }
    }
  }, [reportLivePen, appendPointerEvent, dragSheetWithPointer, ensureWriteRoom, eraseAt, handlePointerDown, inline, inputActive, paintActiveStrokeNow, pointFromEvent, scheduleRedraw, settings.penOnly])

  // ---- Optional handwriting beautifier (desktop) ---------------------------
  // Runs after the pen lifts, never on the hot path: a finished word is queued
  // and beautified once the pen has been idle for BEAUTIFY_IDLE_MS or the next
  // stroke starts a new line. The result replaces the stroke objects (normal
  // strokes, famd unchanged) as ONE undo step, settled over ~150 ms.
  const beautifyPendingRef = useRef<InkStroke[]>([])
  const beautifyTimerRef = useRef(0)
  const beautifyAnimRef = useRef(0)
  const beautifyLiveRef = useRef({ enabled: false, strength: 'subtle' as 'subtle' | 'medium' | 'strong', paperStyle, squareMm: 0, math: false })
  // Read-only probes for the live-board check; they answer only while __beautifyTest is set.
  // Installed in an effect and removed on unmount: a probe assigned while rendering stayed on `window` after the board
  // closed, and its closure kept the whole scope of that board (every stroke of a closed 120k-point page, ~40 MB).
  useEffect(() => {
    if (!inputActive && !beautifyTestFlag()) return undefined
    const hooks = window as unknown as Record<string, unknown>
    const strokesProbe = () => (beautifyTestFlag() ? strokesRef.current : [])
    const pageProbe = () => ({ width: sourceWidthRef.current, height: sourceHeightRef.current })
    hooks.__beautifyStrokes = strokesProbe
    hooks.__beautifyPage = pageProbe
    return () => {
      if (hooks.__beautifyStrokes === strokesProbe) delete hooks.__beautifyStrokes
      if (hooks.__beautifyPage === pageProbe) delete hooks.__beautifyPage
    }
  }, [inputActive])
  beautifyLiveRef.current = {
    enabled: settings.beautifyHandwriting === true && window.fanotes?.platform !== 'web',
    strength: normalizeBeautifyStrength(settings.beautifyStrength),
    paperStyle,
    squareMm: clampPaperSquareMm(settings.paperSquareMm),
    math: mode === 'math' || (mode === 'auto' && recognizedMode === 'math'),
  }

  const flushBeautify = useCallback((batch?: InkStroke[]) => {
    // Deferred flushes (the 0 and 300 ms timers) can fire after the board closed; they must not touch the page of
    // a board that is gone, nor tell the host that a note it no longer shows is dirty.
    if (!mountedRef.current) return
    const live = beautifyLiveRef.current
    const pending = batch ?? beautifyPendingRef.current
    if (!batch) {
      window.clearTimeout(beautifyTimerRef.current)
      beautifyTimerRef.current = 0
    }
    if (!pending.length) return
    if (activeStrokeRef.current) {
      if (!batch) beautifyTimerRef.current = window.setTimeout(() => flushBeautifyRef.current(), 300)
      else window.setTimeout(() => flushBeautifyRef.current(batch), 300)
      return
    }
    if (!batch) beautifyPendingRef.current = []
    if (!(live.enabled || beautifyTestFlag()) || live.math || inkMode !== 'writing') return
    const present = new Set(strokesRef.current)
    const list = pending.filter((stroke) => present.has(stroke))
    if (!list.length) return
    const width = sourceWidthRef.current
    const height = sourceHeightRef.current
    const result = beautifyInk(list, {
      pageWidth: width,
      pageHeight: height,
      strength: live.strength,
      paperStep: beautifyPaperStep(live.paperStyle, live.squareMm, width),
    })
    if (!result.changed) return
    const replacement = new Map<InkStroke, InkStroke>()
    list.forEach((stroke, index) => {
      const points = result.points[index]
      if (!points) return
      const next = { ...stroke, points }
      replacement.set(stroke, next)
      standForStepInk(stroke, next)
    })
    const before = snapshotStrokes(strokesRef.current)
    const final = before.map((stroke) => replacement.get(stroke) ?? stroke)
    pushInkUndoStep(undoRef.current, before)
    endInkRedo()
    const apply = (next: InkStroke[]) => {
      selectedStrokeIndexesRef.follow(strokesRef.current, next)
      strokesRef.current = next
      bumpInkRevision({ updateTranscript: false })
      setDirty(true)
      scheduleRedraw()
    }
    window.cancelAnimationFrame(beautifyAnimRef.current)
    // A heavy page repaints too slowly to animate: apply at once.
    if (before.length > 600 || typeof window.requestAnimationFrame !== 'function') {
      apply(final)
      return
    }
    const startedAt = performance.now()
    const originals = new Map<InkStroke, InkStroke>()
    replacement.forEach((value, key) => originals.set(value, key))
    const step = (now: number) => {
      if (undoRef.current.at(-1) !== before) return
      if (activeStrokeRef.current || strokesRef.current.length !== before.length) {
        // The pen came down or the page changed: settle on the final shape now.
        if (!activeStrokeRef.current && strokesRef.current.length === before.length) apply(final)
        else if (activeStrokeRef.current) strokesRef.current = strokesRef.current.map((stroke) => replacement.get(stroke) ?? stroke)
        return
      }
      const t = Math.min(1, (now - startedAt) / 150)
      if (t >= 1) {
        apply(final)
        return
      }
      const eased = t * t * (3 - 2 * t)
      apply(before.map((stroke) => {
        const target = replacement.get(stroke)
        return target ? { ...target, points: blendStrokePoints(stroke.points, target.points, eased) } : stroke
      }))
      beautifyAnimRef.current = window.requestAnimationFrame(step)
    }
    beautifyAnimRef.current = window.requestAnimationFrame(step)
  }, [bumpInkRevision, inkMode, scheduleRedraw, setDirty, standForStepInk])
  const flushBeautifyRef = useRef(flushBeautify)
  flushBeautifyRef.current = flushBeautify

  const queueBeautify = useCallback((stroke: InkStroke) => {
    // __beautifyTest lets the live-board check switch the feature on in the web build.
    if (!(beautifyLiveRef.current.enabled || beautifyTestFlag()) || !isBeautifyCandidate(stroke)) return
    const pending = beautifyPendingRef.current
    if (pending.length) {
      const width = sourceWidthRef.current
      const height = sourceHeightRef.current
      let top = Infinity
      let bottom = -Infinity
      for (const item of pending) for (const point of item.points) {
        top = Math.min(top, point.y * height)
        bottom = Math.max(bottom, point.y * height)
      }
      const mid = stroke.points.reduce((sum, point) => sum + point.y * height, 0) / stroke.points.length
      const slack = Math.max(bottom - top, 3 * width / 210) * 0.6
      // The pen moved on to another line: finish the one before it now.
      if (mid < top - slack || mid > bottom + slack) {
        // After this pen-up has pushed its own undo step, not before.
        const done = pending.slice()
        beautifyPendingRef.current = []
        window.setTimeout(() => flushBeautifyRef.current(done), 0)
      }
    }
    beautifyPendingRef.current.push(stroke)
    window.clearTimeout(beautifyTimerRef.current)
    beautifyTimerRef.current = window.setTimeout(() => flushBeautifyRef.current(), 600)
  }, [])

  useEffect(() => () => {
    window.clearTimeout(beautifyTimerRef.current)
    window.cancelAnimationFrame(beautifyAnimRef.current)
  }, [])

  const finishPointer = useCallback((event: ReactPointerEvent<HTMLElement> | PointerEvent) => {
    const pointerId = event.pointerId
    // Only the buffered pen or mouse is held back: a finger (pan, palm) or another pointer keeps working.
    if (pendingInkPointerRef.current.some((gesture) => gesture.pointerId === event.pointerId)) return
    if (tabletPanRef.current?.pointerId === pointerId) {
      const coast = event.type === 'pointerup' || event.type === 'pointercancel'
      releaseTabletPan(pointerId, coast)
      if (activePointerRef.current === pointerId) activePointerRef.current = null
      return
    }
    if (activePointerRef.current !== pointerId) return
    if ('preventDefault' in event && typeof event.preventDefault === 'function' && event.cancelable) {
      try { event.preventDefault() } catch { /* ignore */ }
    }
    const native = 'nativeEvent' in event && event.nativeEvent instanceof PointerEvent
      ? event.nativeEvent
      : event as PointerEvent
    const finalPoint = pointFromEvent(native)
    const captureTarget = activePointerTargetRef.current
      ?? ('currentTarget' in event && event.currentTarget instanceof Element ? event.currentTarget : canvasRef.current)
    const pointerType = native.pointerType || lastPointerTypeRef.current
    const endInteraction = () => {
      if (pointerType === 'pen') markPenContact(false)
      const cleanup = applyPenUpInkCleanup({
        activePointerId: activePointerRef.current,
        captureId: lastCapturedPointerIdRef.current,
        lastContactAt: lastPenContactRef.current,
      })
      pointerBoundsRef.current = null
      eraserAnchorRef.current = null
      buttonEraserGestureRef.current = false
      activePointerRef.current = cleanup.session.activePointerId
      inkSessionRef.current = null
      activePointerTargetRef.current = null
      const drawnAlong = draftingLockRef.current
      if (drawnAlong && drawnAlong.kind !== 'compass') {
        // The line is drawn: the picked points have done their job.
        const host = draftingPoseOf(drawnAlong.kind)
        if (host?.throughA || host?.throughB) setDraftingPose(drawnAlong.kind, clearThroughPoints(host), true)
      }
      draftingLockRef.current = null
      if (draftingReadoutRef.current) {
        draftingReadoutRef.current = null
        setDraftingReadout(null)
      }
      if (resizeDirtyRef.current) {
        resizeDirtyRef.current = false
        flushPaintedLayoutGrow()
        planInkWindowNow()
        redraw(true)
      }
      releaseInkPointerCaptures([captureTarget, canvasRef.current, surfaceRef.current, boardRef.current], pointerId)
      if (lastCapturedPointerIdRef.current === pointerId) lastCapturedPointerIdRef.current = null
      clearInkCursor()
      // Hyprland/Wayland: after pen/touch, free keyboard + scroll without requiring a workspace switch.
      // Also free on any cancel/lost-capture so trackpad zoom mid-stroke cannot leave input trapped.
      if (
        pointerType === 'pen'
        || pointerType === 'touch'
        || event.type === 'pointercancel'
        || event.type === 'lostpointercapture'
        || pointerType === 'mouse'
      ) {
        queueMicrotask(() => releaseStuckInputFocus(boardRef.current))
        window.setTimeout(() => releaseStuckInputFocus(boardRef.current), 0)
      }
    }
    if (selectionLoopRef.current) {
      const editLoop = selectionLoopRef.current
      selectionLoopRef.current = null
      selectionStartRef.current = null
      setSelectionLoop([])
      endInteraction()
      const view = tapView()
      const reach = tapReach(pointerType)
      const tapped = selectionPurpose === 'edit' && event.type !== 'pointercancel' && view !== null && isTap(finalPoint ? [...editLoop, finalPoint] : editLoop, view, reach.travel)
      const hit = tapped
        ? strokeAtTap(strokesRef.current, editLoop[0], view, reach.beside, inkExtentOf, (index) => !strokeIsLayerProtected(strokesRef.current[index]))
        : null
      if (event.type === 'pointercancel' || (hit === null && (tapped || !loopIsDrawable(editLoop)))) {
        setSelectionMode(selectionPurpose === 'edit')
        setSelectionRect(null)
        selectedStrokeIndexesRef.current = []
        if (selectionPurpose === 'math-correction') setMathCorrectorEnabled(false)
        return
      }
      const touched = hit === null ? strokesTouchingLasso(strokesRef.current, editLoop) : [hit]
      const loopIndexes = constructionProtects()
        ? selectableIndexes(strokesRef.current, touched, layersRef.current, draftingSettingsRef.current.showConstruction)
        : touched
      if (!loopIndexes.length) {
        setSelectionMode(selectionPurpose === 'edit')
        setSelectionRect(null)
        selectedStrokeIndexesRef.current = []
        if (selectionPurpose === 'math-correction') setMathCorrectorEnabled(false)
        return
      }
      selectionOriginRef.current = null
      selectionMovedRef.current = false
      selectedStrokeIndexesRef.current = loopIndexes
      setSelectionMode(false)
      setSelectionRect(boundsOfInkIndexes(strokesRef.current, loopIndexes, inkExtentOf))
      return
    }
    if (selectionStartRef.current) {
      const start = selectionStartRef.current
      const selection = selectionBetween(start, finalPoint ?? start)
      selectionStartRef.current = null
      endInteraction()
      if (event.type === 'pointercancel' || selection.width < 0.012 || selection.height < 0.012) {
        setSelectionMode(selectionPurpose === 'edit')
        setSelectionRect(null)
        if (selectionPurpose === 'math-correction') setMathCorrectorEnabled(false)
        return
      }
      const selectedStrokes = handwritingStrokes(strokesRef.current.filter((stroke) => strokeIntersectsSelection(stroke, selection, SOURCE_WIDTH)))
      if (!selectedStrokes.length) {
        setSelectionMode(selectionPurpose === 'edit')
        setSelectionRect(null)
        if (selectionPurpose === 'math-correction') setMathCorrectorEnabled(false)
        return
      }
      if (selectionPurpose === 'math-correction') {
        recognitionStrokesRef.current = null
        setSelectionMode(false)
        setSelectionRect(null)
        setRecognitionScope('page')
        void analyzeMathCorrectionSelection(selection, selectedStrokes)
        return
      }
      if (selectionPurpose === 'edit') {
        setSelectionMode(true)
        setSelectionRect(null)
        selectedStrokeIndexesRef.current = []
        return
      }
      recognitionStrokesRef.current = selectedStrokes
      setSelectionMode(false)
      setSelectionRect(selection)
      setRecognitionScope('selection')
      setTokens([])
      setCorrection('')
      setAutomaticResult(null)
      setConversionOpen(true)
      setNotice(null)
      void recognizeLatestRef.current(mode, selectedStrokes)
      return
    }
    if (solverDoubleTapPointRef.current) {
      const point = solverDoubleTapPointRef.current
      solverDoubleTapPointRef.current = null
      activeStrokeRef.current = null
      wipeLiveInk()
      activeRenderedPointCountRef.current = 0
      endInteraction()
      if (event.type !== 'pointercancel') void openMathSolverAtPoint(point)
      scheduleRedraw()
      return
    }
    // By the time of the lift itself: one that was only delivered late is no hold.
    const heldLongEnough = inkSampleTime(native, performance.now()) - shapeLastMoveAtRef.current >= readShapeSnapProfile().dwellMs
    clearShapeDwellTimer()
    if (shapeSnappedRef.current) undoFrozenHold(native)
    const resumed = resumedInkRef.current
    resumedInkRef.current = null
    // The whole stroke takes the place of the part that went on the page when the pen paused.
    if (resumed && activeStrokeRef.current) strokesRef.current = strokesRef.current.filter((stroke) => stroke !== resumed)
    if (heldLongEnough && !shapeSnappedRef.current) trySnapActiveShape()
    // Capture after the snap so pen-up commits the clean figure. The lift
    // sample is applied only when the stroke is still freehand — a snapped
    // line must not gain the small move that happens as the pen leaves.
    const activeStroke = activeStrokeRef.current
    if (shapeSnapAllowsLiveSample(shapeSnappedRef.current) && resolveInkFinishSample(native)) {
      appendPointerEvent(native, true)
    }
    if (
      mathSolverEnabled
      && inkMode === 'writing'
      && gestureToolRef.current === 'pen'
      && event.type !== 'pointercancel'
      && activeStroke?.points.length
      && !shapeSnappedRef.current
      && isShortTapStroke(activeStroke, sourceWidth, sourceHeight)
    ) {
      const tapPoint = activeStroke.points.at(-1)!
      const pending: PendingSolverTap = {
        stroke: activeStroke,
        snapshot: beforeGestureRef.current,
        point: tapPoint,
        at: performance.now(),
        timer: 0,
      }
      activeStrokeRef.current = null
      gestureChangedRef.current = false
      pending.timer = window.setTimeout(commitPendingSolverTap, 420)
      pendingSolverTapRef.current = pending
      endInteraction()
      scheduleRedraw()
      return
    }
    keepStepInk()
    let scribbleDeleted = 0
    let committedHasStroke = true
    if (gestureToolRef.current === 'pen' && activeStroke?.points.length) {
      const handwritingEntries = beforeGestureRef.current
        .map((stroke, index) => ({ stroke, index }))
        .filter(({ stroke }) => isHandwritingStroke(stroke) && !strokeIsLayerProtected(stroke))
      const scribble = inkMode === 'writing' && event.type !== 'pointercancel' && !heldRef.current && !insertStep.running ? detectScribbleErase(
        activeStroke,
        handwritingEntries.map(({ stroke }) => stroke),
        { width: sourceWidth, height: sourceHeight },
        settings.scribbleEraseSensitivity,
      ) : null
      if (scribble) {
        const deleted = new Set(scribble.indexes.map((index) => handwritingEntries[index]?.index).filter((index): index is number => index !== undefined))
        const before = beforeGestureRef.current
        const next = before.filter((_, index) => !deleted.has(index))
        noteErasedInkRef.current(before, next)
        strokesRef.current = next
        scribbleDeleted = before.length - next.length
        noteStrokesErased(scribbleDeleted)
        gestureChangedRef.current = scribbleDeleted > 0
      } else {
        strokesRef.current.push(activeStroke)
        carryStroke(activeStroke)
        committedHasStroke = commitStrokeToCanvas(activeStroke)
        gestureChangedRef.current = true
        // A stroke drawn on a drafting tool is exact; the beautifier must not move it off the edge or circle.
        if (!draftingLockRef.current) queueBeautify(activeStroke)
      }
    }
    activeStrokeRef.current = null
    // Keep the live stroke on screen until the committed bitmap shows it.
    // The redraw below clears the live layer once that has happened.
    if (mayWipeLiveInk({ committedHasStroke, committedPaintRunning: Boolean(inkPaintJobRef.current) })) wipeLiveInk()
    activeRenderedPointCountRef.current = 0
    shapeSnappedRef.current = false
    lineFollowRef.current = null
    endInteraction()
    // If zoom changed during the stroke, upgrade the backing store once the
    // pen lifts. Only a changed pixel size repaints the committed bitmap;
    // the stroke itself was already appended to it. Repainting every stroke
    // on the sheet after each letter made writing slow down as a page filled.
    queueMicrotask(() => {
      if (activeStrokeRef.current) return
      canvasQualityKeyRef.current = ''
      redraw(true)
    })
    if (gestureChangedRef.current) {
      pushInkUndoStep(undoRef.current, beforeGestureRef.current)
      // A stroke tidied by the hold: the first undo gives the freehand stroke back, the second removes it.
      const tidiedRaw = tidiedRawRef.current
      const tidiedAt = tidiedRaw && activeStroke ? strokesRef.current.lastIndexOf(activeStroke) : -1
      if (tidiedRaw && tidiedAt >= 0) {
        const withRaw = snapshotStrokes(strokesRef.current)
        withRaw[tidiedAt] = tidiedRaw
        pushInkUndoStep(undoRef.current, withRaw)
      }
      tidiedRawRef.current = null
      const foreignStep = gestureToolRef.current === 'eraser' ? foreignEraseRef.current?.commit() ?? null : null
      if (foreignStep !== null) foreignStepsRef.current.set(beforeGestureRef.current, foreignStep)
      endInkRedo()
      setTokens([])
      setCorrection('')
      setAutomaticResult(null)
      bumpInkRevision({
        // The drag already punched the bitmap. Marking it dirty here clears
        // the whole overlay once more when the pen lifts.
        redrawCommitted: gestureToolRef.current === 'eraser' ? false : scribbleDeleted > 0 || resumed !== null,
        appendOnly: scribbleDeleted === 0 && !resumed && gestureToolRef.current === 'pen',
        updateTranscript: gestureToolRef.current !== 'pen' || activeStroke?.purpose !== 'art',
      })
      setDirty(true)
      updateHistoryState()
    }
    if (gestureChangedRef.current) {
      const roomGrown = activeStroke && gestureToolRef.current === 'pen' && !scribbleDeleted && strokesRef.current.includes(activeStroke)
        ? ensureSectionRoom(activeStroke)
        : false
      if (!roomGrown) fitPageToInk(activeStroke && strokesRef.current.includes(activeStroke) ? [activeStroke] : [])
    }
    scheduleRedraw()
  }, [analyzeMathCorrectionSelection, appendPointerEvent, bumpInkRevision, carryStroke, clearShapeDwellTimer, commitPendingSolverTap, commitStrokeToCanvas, ensureSectionRoom, fitPageToInk, inkExtentOf, flushPaintedLayoutGrow, inkMode, keepStepInk, mathSolverEnabled, mode, openMathSolverAtPoint, pointFromEvent, readShapeSnapProfile, planInkWindowNow, redraw, releaseTabletPan, scheduleRedraw, selectionPurpose, setDirty, settings.scribbleEraseSensitivity, sourceHeight, sourceWidth, trySnapActiveShape, undoFrozenHold, queueBeautify, updateHistoryState, wipeLiveInk])
  replayPointerRef.current = { down: handlePointerDown, move: handlePointerMove, up: finishPointer }

  const readDraftingDisplay = useCallback((): DraftingDisplay => {
    const surface = surfaceRef.current
    const canvas = canvasRef.current
    const paper = inline
      ? (surface?.closest('.unified-paper') as HTMLElement | null)
        ?? (canvas?.closest('.unified-paper') as HTMLElement | null)
      : null
    const node = paper ?? surface ?? canvas
    return {
      width: Math.max(1, node?.offsetWidth ?? sourceWidthRef.current),
      height: Math.max(1, node?.offsetHeight ?? sourceHeightRef.current),
    }
  }, [inline])

  /** Compass strokes are construction strokes unless the option is off; construction mode makes every stroke one. */
  const withConstruction = (stroke: InkStroke): InkStroke => {
    const drafting = draftingSettingsRef.current
    return drafting.compassConstruction || drafting.constructionMode
      ? { ...stroke, ...constructionStrokeFields() }
      : stroke
  }

  const handleCompassDraw = useCallback((event: CompassDrawEvent) => {
    /**
     * Sheet geometry, read again after every grow: a page that just gained
     * room for the arc has a new height, and radii sampled against the old one
     * would paint an ellipse.
     */
    const geometry = () => ({
      sw: sourceWidthRef.current,
      sh: sourceHeightRef.current,
      display: readDraftingDisplay(),
    })
    const toPoint = (x: number, y: number): StrokePoint => ({
      x,
      y,
      t: Math.round(performance.now() * 100) / 100,
      pressure: 0.62,
      tiltX: 0,
      tiltY: 0,
      pointerType: 'compass',
    })
    const makeStroke = (points: StrokePoint[]): InkStroke => withConstruction(
      inkMode === 'drawing'
        ? {
            points,
            baseWidth: artWidth,
            pressureEnabled: false,
            color: inkColorForBrush(artBrush, penColor, artColor),
            purpose: 'art',
            brush: artBrush,
            colorEffect: artEffect,
            opacity: artOpacity,
            keepColor: (artBrush === 'marker' || artBrush === 'highlighter') && markerKeepColor ? true : undefined,
            textureSeed: strokeTextureSeed(performance.now()),
          }
        : {
            points,
            baseWidth: penWidth,
            pressureEnabled: false,
            color: penColor,
            purpose: 'handwriting',
            brush: 'fineliner',
            colorEffect: 'solid',
            opacity: 1,
          },
    )
    /**
     * Makes room for the whole circle (far corner, then near corner: the sheet
     * may also grow up/left) and returns the geometry that is current afterwards.
     * Poses are remapped by the grow, so callers re-read compassPoseRef.
     */
    const growForPose = (start: CompassPose) => {
      let pose = start
      for (const sign of [1, -1]) {
        const g = geometry()
        const { rx, ry } = compassRadiiNorm(pose.radiusMm, g.sw, g.sh, g.display)
        ensureWriteRoom(pose.y + sign * (ry + 0.02), pose.x + sign * (rx + 0.02))
        pose = compassPoseRef.current ?? pose
      }
      return geometry()
    }
    const drafting = draftingSettingsRef.current
    /** Small cross at the needle, when the construction should keep its centre. */
    const centreMarkStrokes = (pose: CompassPose, g = geometry()): InkStroke[] => (
      drafting.compassCentreMark
        ? compassCentreMarkSegments(pose, g.sw, g.sh, g.display).map((segment) => makeStroke(segment.map((point) => toPoint(point.x, point.y))))
        : []
    )
    /** One undo step for the arc/circle together with its centre mark. */
    const commitReadyStrokes = (strokes: Array<InkStroke | null>) => {
      activeStrokeRef.current = null
      wipeLiveInk()
      activeRenderedPointCountRef.current = 0
      const ready = strokes.filter((stroke): stroke is InkStroke => Boolean(stroke && stroke.points.length >= 2 && !(stroke.construction === true && activeLayerLocked())))
      if (strokes.some((stroke) => stroke && stroke.points.length >= 2) && !ready.length) refuseLockedLayer()
      if (!ready.length) {
        scheduleRedraw()
        return
      }
      pushInkUndoStep(undoRef.current, beforeGestureRef.current)
      endInkRedo()
      for (const stroke of ready) {
        strokesRef.current.push(stroke)
        carryStroke(stroke)
        commitStrokeToCanvas(stroke)
      }
      bumpInkRevision({ redrawCommitted: false, appendOnly: true, updateTranscript: ready.some((stroke) => stroke.purpose !== 'art') })
      setDirty(true)
      updateHistoryState()
      fitPageToInk(ready)
      scheduleRedraw()
    }

    if (event.type === 'arc') {
      if (activePointerRef.current !== null || activeStrokeRef.current) return
      const before = compassPoseRef.current ?? event.pose
      const from = before.rotation
      const to = from + event.sweep
      const g = growForPose(before)
      const pose = compassPoseRef.current ?? before
      const points = [
        ...sampleCompassArc(pose, from, from, g.sw, g.sh, 0.035, g.display),
        ...sampleCompassArc(pose, from, to, g.sw, g.sh, 0.035, g.display),
      ].map((point) => toPoint(point.x, point.y))
      beforeGestureRef.current = snapshotStrokes(strokesRef.current)
      commitReadyStrokes([makeStroke(points), ...centreMarkStrokes(pose, g)])
      // Like a real compass, the pencil now rests at the end of the arc.
      const turned = { ...pose, rotation: to }
      compassPoseRef.current = turned
      setCompassPose(turned)
      return
    }

    if (event.type === 'begin') {
      if (activePointerRef.current !== null) return
      beforeGestureRef.current = snapshotStrokes(strokesRef.current)
      gestureChangedRef.current = true
      gestureToolRef.current = 'pen'
      activeRenderedPointCountRef.current = 0
      const g = growForPose(event.pose)
      const pose = compassPoseRef.current ?? event.pose
      const first = sampleCompassArc(pose, pose.rotation, pose.rotation, g.sw, g.sh, 0.035, g.display)[0]
      if (!first) return
      activeStrokeRef.current = makeStroke([toPoint(first.x, first.y)])
      paintActiveStrokeNow()
      return
    }
    if (event.type === 'append') {
      const stroke = activeStrokeRef.current
      if (!stroke) return
      // The grow remaps the stroke so far together with the pose; the new
      // samples are taken around the remapped needle.
      const g = growForPose(event.pose)
      const extra = sampleCompassArc(
        compassPoseRef.current ?? event.pose,
        event.fromAngle,
        event.toAngle,
        g.sw,
        g.sh,
        0.035,
        g.display,
      )
      for (const point of extra) stroke.points.push(toPoint(point.x, point.y))
      if (!paintActiveStrokeNow()) scheduleRedraw()
      return
    }
    if (event.type === 'cancel') {
      activeStrokeRef.current = null
      wipeLiveInk()
      activeRenderedPointCountRef.current = 0
      scheduleRedraw()
      return
    }
    if (event.type === 'commit') {
      const pose = compassPoseRef.current ?? event.pose
      commitReadyStrokes([activeStrokeRef.current, ...centreMarkStrokes(pose)])
      return
    }
    const g = growForPose(event.pose)
    const pose = compassPoseRef.current ?? event.pose
    // The same circle again (same centre and radius to 0.1 mm) would only stack identical ink.
    const radii = compassRadiiNorm(pose.radiusMm, g.sw, g.sh, g.display)
    if (hasSameCircle(strokesRef.current, pose.x, pose.y, radii.rx, radii.ry, pose.radiusMm)) return
    const points = sampleCompassCircle(pose, g.sw, g.sh, g.display).map((point) => toPoint(point.x, point.y))
    beforeGestureRef.current = snapshotStrokes(strokesRef.current)
    commitReadyStrokes([makeStroke(points), ...centreMarkStrokes(pose, g)])
  }, [artBrush, artColor, artEffect, artOpacity, artWidth, bumpInkRevision, commitStrokeToCanvas, ensureWriteRoom, fitPageToInk, inkMode, markerKeepColor, paintActiveStrokeNow, penColor, penWidth, readDraftingDisplay, scheduleRedraw, setDirty, updateHistoryState, wipeLiveInk])

  /** Centre of the sheet the user can currently see, in normalised sheet coordinates. */
  const visibleSheetCentre = useCallback((): { x: number; y: number } => {
    const paper = inline ? resolvePaperElement() : (surfaceRef.current ?? canvasRef.current)
    if (!paper) return { x: 0.5, y: 0.4 }
    const paperBox = paper.getBoundingClientRect()
    if (paperBox.width < 1 || paperBox.height < 1) return { x: 0.5, y: 0.4 }
    const scroller = paper.closest('.unified-note-view, .lw-draw-workspace') as HTMLElement | null
    const view = scroller?.getBoundingClientRect() ?? paperBox
    const left = Math.max(paperBox.left, view.left)
    const right = Math.min(paperBox.right, view.right)
    const top = Math.max(paperBox.top, view.top)
    const bottom = Math.min(paperBox.bottom, view.bottom)
    if (right <= left || bottom <= top) return { x: 0.5, y: 0.4 }
    return {
      x: Math.min(1, Math.max(0, ((left + right) / 2 - paperBox.left) / paperBox.width)),
      y: Math.min(1, Math.max(0, ((top + bottom) / 2 - paperBox.top) / paperBox.height)),
    }
  }, [inline, resolvePaperElement])

  const showDraftingTool = useCallback((kind: DraftingKind) => {
    const centre = visibleSheetCentre()
    const sw = sourceWidthRef.current
    const sh = sourceHeightRef.current
    // A second tool does not land on top of the first: step down the sheet
    // until the origin is clear of every tool that is already out.
    const others = [rulerPoseRef.current, setSquarePoseRef.current, compassPoseRef.current].filter((other): other is DraftingPose => Boolean(other))
    let target = { x: centre.x, y: centre.y }
    for (let step = 0; step < 4; step += 1) {
      const clear = others.every((other) => (
        Math.hypot(normToMm(other.x - target.x, sw), normToMm(other.y - target.y, sh)) > 20
      ))
      if (clear) break
      target = { x: target.x, y: target.y + mmToNorm(45, sh) }
    }
    const pose = keepPoseOnSheet(
      kind,
      { ...defaultPoseFor(kind, draftingSettingsRef.current), x: target.x, y: target.y },
      sw,
      sh,
    )
    setDraftingPose(kind, pose)
    activeDraftingKindRef.current = kind
    setActiveDraftingKind(kind)
  }, [setDraftingPose, visibleSheetCentre])

  const toggleDraftingTool = useCallback((kind: DraftingKind) => {
    if (draftingPoseOf(kind)) {
      setDraftingPose(kind, null)
      return
    }
    showDraftingTool(kind)
  }, [draftingPoseOf, setDraftingPose, showDraftingTool])

  /** Brings a tool back into view with its rotation reset; size and radius stay. */
  const recentreDraftingTool = useCallback((kind: DraftingKind) => {
    const current = draftingPoseOf(kind)
    if (!current) return
    const centre = visibleSheetCentre()
    setDraftingPose(kind, keepPoseOnSheet(kind, { ...current, x: centre.x, y: centre.y, rotation: 0 }, sourceWidthRef.current, sourceHeightRef.current))
  }, [draftingPoseOf, setDraftingPose, visibleSheetCentre])

  const activateDraftingTool = useCallback((kind: DraftingKind) => {
    activeDraftingKindRef.current = kind
    setActiveDraftingKind(kind)
    const board = boardRef.current
    if (board && !board.contains(document.activeElement)) {
      try { board.focus({ preventScroll: true }) } catch { /* ignore */ }
    }
  }, [])

  /** One tap: the angle locks and the tool only slides across its edge, measured from where it stands now. */
  const toggleParallelShift = useCallback((kind: DraftingKind) => {
    const pose = draftingPoseOf(kind)
    if (!pose || kind === 'compass') return
    setDraftingPose(kind, setParallelMode(pose, !pose.parallel), true)
    activateDraftingTool(kind)
  }, [activateDraftingTool, draftingPoseOf, setDraftingPose])

  const resetParallelShift = useCallback((kind: DraftingKind) => {
    const pose = draftingPoseOf(kind)
    if (pose) setDraftingPose(kind, resetParallelReference(pose), true)
  }, [draftingPoseOf, setDraftingPose])

  /** Slides a parallel-shift tool by exactly `stepMm` (default: the step setting). */
  const stepParallelShift = useCallback((kind: DraftingKind, direction: 1 | -1, stepMm?: number) => {
    const pose = draftingPoseOf(kind)
    if (!pose || kind === 'compass' || !pose.parallel || pose.pinned) return
    const step = stepMm ?? draftingSettingsRef.current.parallelStepMm
    setDraftingPose(kind, stepParallelPose(pose, step, direction, sourceWidthRef.current, sourceHeightRef.current))
  }, [draftingPoseOf, setDraftingPose])

  /** One tap, then two taps on the sheet: the tool's edge goes through both points. */
  const toggleDraftingPick = useCallback((kind: DraftingKind) => {
    if (kind === 'compass') return
    const pose = draftingPoseOf(kind)
    if (!pose) return
    if (draftingPickRef.current?.kind === kind) {
      updateDraftingPick(null)
      return
    }
    if (pose.pinned) return
    updateDraftingPick({ kind, points: [] })
    activateDraftingTool(kind)
  }, [activateDraftingTool, draftingPoseOf, updateDraftingPick])

  /** A tap while picking: ink and selections never see it. Returns true when the tap was taken. */
  /** True when this pen-down lands on a ruler or set square body, deeper than the snap band at its rim. */
  const toolBodyUnderPointer = (native: PointerEvent): boolean => {
    if (tool !== 'pen' || tapToolRef.current) return false
    const guides: DraftingToolState[] = []
    if (rulerPoseRef.current) guides.push({ kind: 'ruler', pose: rulerPoseRef.current })
    if (setSquarePoseRef.current) guides.push({ kind: 'setSquare', pose: setSquarePoseRef.current })
    if (!guides.length) return false
    const point = pointFromEvent(native, true)
    if (!point) return false
    const display = readDraftingDisplay()
    return penDownOnToolBody(
      point.x,
      point.y,
      guides,
      sourceWidthRef.current,
      sourceHeightRef.current,
      display,
      { thresholdMm: magnetThresholdMm(draftingSettingsRef.current.magnet) },
    )
  }
  toolBodyUnderPointerRef.current = toolBodyUnderPointer

  const handleDraftingPick = useCallback((event: ReactPointerEvent<HTMLElement>): boolean => {
    if (!draftingPickRef.current) return false
    if (event.pointerType === 'mouse' && event.button !== 0) return true
    if (event.cancelable) event.preventDefault()
    try { boardRef.current?.focus({ preventScroll: true }) } catch { /* ignore */ }
    const take = (native: PointerEvent) => {
      const pick = draftingPickRef.current
      if (!pick) return
      const point = pointFromEvent(native, true)
      if (!point) return
      const width = sourceWidthRef.current
      const height = sourceHeightRef.current
      const radius = magnetThresholdMm(draftingSettingsRef.current.magnet)
      const picked = nearestInkPoint(point.x, point.y, strokesRef.current, width, height, radius) ?? { x: point.x, y: point.y }
      if (pick.points.length === 0) {
        updateDraftingPick({ ...pick, points: [picked] })
        return
      }
      const pose = draftingPoseOf(pick.kind)
      const placed = pose ? placeEdgeThroughPoints(pick.kind, pose, pick.points[0], picked, width, height) : null
      if (!placed) {
        // Same spot twice: keep A and wait for a different second point.
        updateDraftingPick({ ...pick, tooClose: true })
        return
      }
      setDraftingPose(pick.kind, placed.pose, true)
      updateDraftingPick(null)
    }
    if (event.pointerType === 'touch') {
      // A finger may be about to pan or pinch: only a tap that stays put counts.
      if (!event.isPrimary) return true
      const start = { id: event.pointerId, x: event.clientX, y: event.clientY, native: event.nativeEvent }
      watchPointerLift(window, start.id, (up) => {
        if (Math.hypot(up.clientX - start.x, up.clientY - start.y) < 12) take(start.native)
      })
      return true
    }
    take(event.nativeEvent)
    return true
  }, [draftingPoseOf, pointFromEvent, setDraftingPose, updateDraftingPick])

  /** Ink the compass needle and pencil snap to: the strokes as they are right now. */
  const compassSnapInk = useCallback(() => strokesRef.current, [])

  /** Arrow keys nudge, Q/E turn, F flips — for the tool touched last. */
  const handleDraftingKey = useCallback((event: React.KeyboardEvent): boolean => {
    const kind = activeDraftingKindRef.current
    if (!kind || event.ctrlKey || event.metaKey || event.altKey) return false
    // Letters and arrows typed into a text box, field or input belong to that text, not to the tool.
    const target = event.target
    if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return false
    const pose = draftingPoseOf(kind)
    if (!pose) return false
    const nudges: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }
    const nudge = nudges[event.key]
    if (nudge) {
      event.preventDefault()
      if (pose.pinned) return true
      if (pose.parallel && kind !== 'compass') {
        // Parallel shift: the arrow that points across the edge slides it by one step (Shift: 1 mm).
        const direction = parallelArrowDirection(pose.rotation, { x: nudge[0], y: nudge[1] })
        if (direction !== 0) stepParallelShift(kind, direction, event.shiftKey ? 1 : undefined)
        return true
      }
      const stepMm = event.shiftKey ? 10 : 1
      setDraftingPose(kind, nudgePose(pose, nudge[0] * stepMm, nudge[1] * stepMm, sourceWidthRef.current, sourceHeightRef.current))
      return true
    }
    const key = keyOf(event).toLowerCase()
    if (parallelTools && kind !== 'compass' && (key === 'g' || key === 'z')) {
      event.preventDefault()
      if (key === 'g') toggleParallelShift(kind)
      else toggleDraftingPick(kind)
      return true
    }
    if (kind === 'compass') {
      const current = asCompassPose(pose)
      const unit = draftingSettingsRef.current.unit
      if (key === 'enter' || key === ' ') {
        // The whole circle, like the tap on it.
        event.preventDefault()
        handleCompassDraw({ type: 'circle', pose: current })
        return true
      }
      if (key === '+' || key === '=' || key === '-' || key === '_') {
        // One whole millimetre (1/16 inch) per press, Shift: ten (a quarter inch).
        event.preventDefault()
        if (pose.pinned) return true
        const step = (unit === 'in' ? MM_PER_INCH / 16 * (event.shiftKey ? 4 : 1) : event.shiftKey ? 10 : 1) * (key === '+' || key === '=' ? 1 : -1)
        const next = detentRadiusMm(current.radiusMm + step, unit)
        setDraftingPose(kind, { ...current, radiusMm: clampCompassRadius(next) })
        return true
      }
    }
    if (key === 'q' || key === 'e') {
      event.preventDefault()
      if (pose.pinned || pose.parallel) return true
      const settingsStep = draftingSettingsRef.current.angleStep
      const stepDeg = event.shiftKey ? 15 : settingsStep || 1
      const direction = key === 'e' ? 1 : -1
      const raw = pose.rotation + direction * stepDeg * Math.PI / 180
      setDraftingPose(kind, { ...pose, rotation: settingsStep ? snapAngle(raw, settingsStep) : raw })
      return true
    }
    if (key === 'f' && kind === 'setSquare') {
      event.preventDefault()
      setDraftingPose(kind, { ...pose, flipped: !pose.flipped })
      return true
    }
    return false
  }, [draftingPoseOf, handleCompassDraw, parallelTools, setDraftingPose, stepParallelShift, toggleDraftingPick, toggleParallelShift])

  /**
   * Hard-stop any in-progress pen/mouse stroke and scrub leftover pointer capture.
   * Used when trackpad zoom/pan interleaves with tablet input (Hyprland freezes the
   * crosshair cursor and blocks chrome clicks until capture is released).
   */
  const forceEndActivePointer = useCallback((
    reason: 'view-gesture' | 'cross-device' | 'watchdog' | 'blur' | 'escape' = 'watchdog',
    sample?: PointerEvent | ReactPointerEvent<HTMLElement>,
  ) => {
    void reason
    cancelFingerPanFling()
    tabletPanRef.current = null
    const pointerId = activePointerRef.current
    const scrubId = pointerId ?? lastCapturedPointerIdRef.current
    if (pointerId !== null) {
      const native = sample && 'nativeEvent' in sample && sample.nativeEvent instanceof PointerEvent
        ? sample.nativeEvent
        : sample instanceof PointerEvent ? sample : null
      if (native && native.pointerId === pointerId) {
        finishPointer(native)
      } else {
        const synthetic = {
          pointerId,
          type: 'pointercancel',
          pointerType: lastPointerTypeRef.current,
          clientX: Number.NaN,
          clientY: Number.NaN,
          pressure: 0,
          tiltX: 0,
          tiltY: 0,
          buttons: 0,
          button: -1,
          timeStamp: performance.now(),
          preventDefault() {},
          cancelable: false,
        } as unknown as PointerEvent
        finishPointer(synthetic)
      }
    } else if (activeStrokeRef.current) {
      activeStrokeRef.current = null
      pointerBoundsRef.current = null
      wipeLiveInk()
      activeRenderedPointCountRef.current = 0
      scheduleRedraw()
    }
    releaseInkPointerCaptures(
      [activePointerTargetRef.current, canvasRef.current, surfaceRef.current, boardRef.current],
      scrubId,
    )
    lastCapturedPointerIdRef.current = null
    activePointerRef.current = null
    inkSessionRef.current = null
    activePointerTargetRef.current = null
    pointerBoundsRef.current = null
    clearInkCursor()
    releaseStuckInputFocus(boardRef.current)
    queueMicrotask(() => {
      releaseStuckInputFocus(boardRef.current)
      clearInkCursor()
    })
    window.setTimeout(() => {
      releaseStuckInputFocus(boardRef.current)
      clearInkCursor()
    }, 0)
    if (sawPenRef.current) markPenContact(false)
  }, [cancelFingerPanFling, finishPointer, markPenContact, scheduleRedraw])
  forceEndActivePointerRef.current = forceEndActivePointer

  // Track the eraser-mapped pen button on every pen sample, before the board
  // handlers read it (window capture runs first). Releasing the button, a
  // cancel, or the pen leaving the sheet ends a held-button erase.
  const tabletButtonsRef = effectiveButtonsRef
  useEffect(() => {
    const overOwnSheet = (target: EventTarget | null) => (
      target instanceof Element
      && Boolean(boardRef.current?.contains(target))
      && isInkSurfaceTarget(target)
    )
    const onPenSample = (event: PointerEvent) => {
      if (event.pointerType !== 'pen') return
      const overSheet = event.type !== 'pointercancel'
        && overOwnSheet(event.type === 'pointerout' ? event.relatedTarget : event.target)
      const hold = nextPenEraserHold(penEraserHoldRef.current, event, tabletButtonsRef.current, overSheet)
      penEraserHoldRef.current = hold
      if (!buttonEraserGestureRef.current || activePointerRef.current !== event.pointerId) return
      if (penEraserHeldFor(hold, event.pointerId)) return
      // No sample point: a release or leave must not erase where the pen went.
      forceEndActivePointerRef.current('watchdog')
    }
    const types = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerout'] as const
    for (const type of types) window.addEventListener(type, onPenSample, true)
    return () => {
      for (const type of types) window.removeEventListener(type, onPenSample, true)
      penEraserHoldRef.current = null
    }
  }, [])

  // Register the board's commands. With several boards open (split view) the one the pen or mouse touched last answers.
  useEffect(() => {
    const ids = Object.keys(penCommandsRef.current)
    const make = () => Object.fromEntries(ids.map((id) => [id, () => penCommandsRef.current[id]?.()]))
    let unregister = registerPenCommands(make())
    const claim = () => { unregister(); unregister = registerPenCommands(make()) }
    const root = boardRef.current
    root?.addEventListener('pointerdown', claim, true)
    root?.addEventListener('focusin', claim)
    return () => {
      root?.removeEventListener('pointerdown', claim, true)
      root?.removeEventListener('focusin', claim)
      unregister()
    }
  }, [])

  const discardHandGestureRef = useRef(() => {})
  discardHandGestureRef.current = () => {
    // Two fingers take the sheet. The one-finger pan must stop or both would scroll.
    cancelFingerPanFling()
    tabletPanRef.current = null
    if (lastPointerTypeRef.current !== 'touch') {
      if (activePointerRef.current !== null || activeStrokeRef.current) {
        forceEndActivePointerRef.current('view-gesture')
      }
      return
    }
    if (
      activePointerRef.current === null
      && !activeStrokeRef.current
      && !gestureChangedRef.current
    ) return
    if (pendingSolverTapRef.current) {
      window.clearTimeout(pendingSolverTapRef.current.timer)
      pendingSolverTapRef.current = null
    }
    strokesRef.current = snapshotStrokes(beforeGestureRef.current)
    activeStrokeRef.current = null
    gestureChangedRef.current = false
    selectionStartRef.current = null
    selectionLoopRef.current = null
    setSelectionLoop([])
    setSelectionRect(null)
    shapeSnappedRef.current = false
    lineFollowRef.current = null
    resumedInkRef.current = null
    clearShapeDwellTimer()
    const pointerId = activePointerRef.current ?? lastCapturedPointerIdRef.current
    releaseInkPointerCaptures(
      [activePointerTargetRef.current, canvasRef.current, surfaceRef.current, boardRef.current],
      pointerId,
    )
    activePointerRef.current = null
    inkSessionRef.current = null
    lastCapturedPointerIdRef.current = null
    activePointerTargetRef.current = null
    pointerBoundsRef.current = null
    wipeLiveInk()
    activeRenderedPointCountRef.current = 0
    committedCanvasDirtyRef.current = true
    redraw(true)
  }

  useEffect(() => {
    const onClaim = (event: Event) => {
      const root = (event as CustomEvent<{ root?: Node }>).detail?.root
      const board = boardRef.current
      if (!board || !(root instanceof Node) || !root.contains(board)) return
      discardHandGestureRef.current()
    }
    window.addEventListener(HAND_GESTURE_CLAIM, onClaim)
    return () => {
      window.removeEventListener(HAND_GESTURE_CLAIM, onClaim)
      if (penContactTimerRef.current) window.clearTimeout(penContactTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (inputActive) return
    pausedInkRef.current = null
    forceEndActivePointer('watchdog')
  }, [forceEndActivePointer, inputActive])

  // Global safety net: leftover capture retargets every click onto the sheet, so
  // ribbon/tab buttons look dead. Keyboard mode must not keep these capture-phase
  // locks — that is the 1788698537115 “can't press most of the things” stall.
  useEffect(() => {
    if (!overlayGlobalPointerLockOn(inline, inputActive)) {
      forceEndActivePointer('watchdog')
      releaseStuckInputFocus(boardRef.current)
      return
    }
    const captureTargets = () => [
      activePointerTargetRef.current,
      canvasRef.current,
      surfaceRef.current,
      boardRef.current,
    ]
    const scrub = (pointerId: number | null) => {
      releaseInkPointerCaptures(captureTargets(), pointerId)
      if (pointerId !== null && lastCapturedPointerIdRef.current === pointerId) {
        lastCapturedPointerIdRef.current = null
      }
    }
    const onWindowPointerMove = (event: PointerEvent) => {
      if (dragSheetWithPointerRef.current(event.pointerId, event.clientX, event.clientY, event.buttons)) return
      if (pausedInkRef.current) {
        const seen = inkAfterPause(pausedInkRef.current.pointer, event)
        if (seen === 'gone') pausedInkRef.current = null
        else if (seen === 'hover') pausedInkRef.current.pointer.lifted = true
      }
      if (!inputActive || activePointerRef.current !== event.pointerId) return
      const now = performance.now()
      const heldEraser = buttonEraserGestureRef.current && penEraserHeldFor(penEraserHoldRef.current, event.pointerId)
      // Same helper as canvas move: pressure flicker must not cut a live stroke.
      if (!heldEraser && shouldHardEndInkPointerSession(inkSessionRef.current, now, event)) {
        forceEndActivePointer('watchdog', event)
        return
      }
      if (inkSessionRef.current) {
        inkSessionRef.current = touchInkPointerSession(inkSessionRef.current, event, now)
        if (heldEraser) inkSessionRef.current = { ...inkSessionRef.current, lastContactAt: now }
      }
      const canvas = canvasRef.current
      const hitTarget = inline ? surfaceRef.current : canvas
      if (hitTarget && (event.target === hitTarget || (event.target instanceof Node && hitTarget.contains(event.target)))) {
        return
      }
      if (selectionLoopRef.current) {
        const samples = event.getCoalescedEvents?.() ?? [event]
        for (const sample of samples) {
          const next = pointFromEvent(sample)
          const loop: LassoPoint[] | null = selectionLoopRef.current
          if (!next || !loop) continue
          const extended = appendLoopPoint(loop, next)
          if (extended === loop) continue
          selectionLoopRef.current = extended
          setSelectionLoop(extended)
        }
        return
      }
      if (selectionStartRef.current) {
        const next = pointFromEvent(event)
        if (next) setSelectionRect(selectionBetween(selectionStartRef.current, next))
        return
      }
      if (event.pointerType === 'pen') {
      lastPenContactRef.current = performance.now()
      markPenContact(true)
    }
      const events = event.getCoalescedEvents?.() ?? [event]
      if (gestureToolRef.current === 'eraser') {
        eraseAt(events.map((event, index) => pointFromEvent(event, index > 0)).filter((point): point is StrokePoint => Boolean(point)))
      } else {
        for (const sample of events) appendPointerEvent(sample, true)
        const predicted = event.getPredictedEvents?.() ?? []
        if (activeStrokeRef.current && !paintActiveStrokeNow(predicted)) scheduleRedraw()
        const latest = activeStrokeRef.current?.points.at(-1)
        if (latest) ensureWriteRoom(latest.y, latest.x)
      }
    }
    const onWindowPointerEnd = (event: PointerEvent) => {
      if (event.type !== 'lostpointercapture' && pausedInkRef.current?.pointer.pointerId === event.pointerId) pausedInkRef.current = null
      if (activePointerRef.current === event.pointerId) finishPointer(event)
      else {
        // Finger pan does not take the ink pointer, so a lift off the sheet
        // still has to drop it. A pen-button pan is finished above.
        // pointerup coasts like keyboard-mode scrolling; cancel just lets go.
        if (event.type === 'pointerup') releaseTabletPan(event.pointerId, true)
        else if (tabletPanRef.current?.pointerId === event.pointerId) tabletPanRef.current = null
        scrub(event.pointerId)
      }
    }
    /** Another contact while the pen may still rest on the sheet. A touch never ends that: what the pen writes next has to be there. */
    const settlePausedInk = (event: PointerEvent) => {
      const paused = pausedInkRef.current?.pointer
      if (!paused) return
      if (event.pointerType !== 'touch' || event.pointerId === paused.pointerId) pausedInkRef.current = null
      // A finger on a button, or one that may write or pan: the pen starts a new stroke after it.
      else if (!isInkSurfaceTarget(event.target) || hitTestChrome(event.clientX, event.clientY) || !isPalmBesidePause(paused, event, performance.now())) paused.lifted = true
    }
    const onWindowPointerDown = (event: PointerEvent) => {
      settlePausedInk(event)
      // A new touch stops a coast the way a tap stops keyboard-mode scrolling.
      // A mouse echo of the finger that just lifted must not stop it.
      if (!(event.pointerType === 'mouse' && performance.now() - lastFingerPanAtRef.current < 500)) cancelFingerPanFling()
      const chrome = hitTestChrome(event.clientX, event.clientY)
      if (chrome) {
        const stuck = activePointerRef.current !== null
          || lastCapturedPointerIdRef.current !== null
          || activeStrokeRef.current
        if (stuck) forceEndActivePointer('cross-device')
        else scrub(event.pointerId)
        // Capture retargets the event onto the canvas. Replay the click on the
        // real button so the first tap after writing still works.
        const control = clickableChromeControl(chrome)
        if (control instanceof HTMLElement && isInkSurfaceTarget(event.target) && event.target !== control) {
          event.preventDefault()
          event.stopPropagation()
          queueMicrotask(() => {
            if (typeof control.click === 'function') control.click()
          })
        }
        return
      }
      if (isInkSurfaceTarget(event.target)) {
        if (activePointerRef.current !== null && event.pointerId !== activePointerRef.current) {
          // A touch while the pen writes or rests is the palm: ending the stroke here lost whatever the pen wrote after it,
          // and once the pen had rested for a moment the palm drew.
          if (isPalmBesidePen(inkSessionRef.current, event, performance.now())) return
          forceEndActivePointer('cross-device')
        }
        return
      }
      // Clicking any chrome (ribbon, tabs, menus, HUD) must free a stuck pen first,
      // including the same pointer id — otherwise capture swallows the click.
      if (activePointerRef.current !== null || lastCapturedPointerIdRef.current !== null || activeStrokeRef.current) {
        forceEndActivePointer('cross-device')
      } else {
        scrub(event.pointerId)
      }
    }
    const onWheel = () => {
      pausedInkRef.current = null
      cancelFingerPanFling()
      if (activePointerRef.current !== null || lastCapturedPointerIdRef.current !== null || inkSessionRef.current) {
        forceEndActivePointer('view-gesture')
      }
    }
    const onGotCapture = (event: PointerEvent) => {
      if (keepGotPointerCaptureId(event.pointerId, activePointerRef.current)) {
        lastCapturedPointerIdRef.current = event.pointerId
      }
    }
    const onWindowBlur = () => {
      pausedInkRef.current = null
      forceEndActivePointer('blur')
      letGoOfPageRef.current()
    }
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') return
      forceEndActivePointer('blur')
      letGoOfPageRef.current()
    }
    /** Ends the silent pointer like a lift and keeps what is needed if it turns out to have rested on the sheet. */
    const endSilentPointer = () => {
      const session = inkSessionRef.current
      const erasing = gestureToolRef.current === 'eraser' && !activeStrokeRef.current
      const drawing = gestureToolRef.current === 'pen' && Boolean(activeStrokeRef.current?.points.length)
      if (!session || activePointerRef.current !== session.pointerId || selectionStartRef.current || selectionLoopRef.current || !(erasing || drawing)) {
        forceEndActivePointer('watchdog')
        return
      }
      if (drawing && !shapeSnappedRef.current && performance.now() - shapeLastMoveAtRef.current >= readShapeSnapProfile().dwellMs) trySnapActiveShape()
      const paused = {
        pointer: pausedInkPointer(session),
        snapped: shapeSnappedRef.current,
        lineFollow: lineFollowRef.current,
        tidiedRaw: tidiedRawRef.current,
        heldRaw: heldRawRef.current,
        lastMoveAt: shapeLastMoveAtRef.current,
        draftingLock: draftingLockRef.current,
      }
      const drawn = activeStrokeRef.current
      const before = beforeGestureRef.current
      // The lift this stands for is a guess: it says nothing about the pause before it.
      heldRawRef.current = null
      forceEndActivePointer('watchdog')
      const tap = pendingSolverTapRef.current?.stroke === drawn ? pendingSolverTapRef.current : null
      const onPage = drawing && strokesRef.current.at(-1) === drawn
      pausedInkRef.current = {
        ...paused,
        stroke: drawn && (tap || onPage) ? drawn : null,
        undoTop: tap ? tap.snapshot : undoRef.current.at(-1),
        undoSteps: tap ? 1 : undoRef.current.length - Math.max(0, undoRef.current.lastIndexOf(before)),
      }
    }
    const onWatchdog = () => {
      const now = performance.now()
      // A pen hovering still with the eraser button held sends no samples.
      const heldEraser = buttonEraserGestureRef.current
        && activePointerRef.current !== null
        && penEraserHeldFor(penEraserHoldRef.current, activePointerRef.current)
      if (!heldEraser && shouldHardEndInkPointerSession(inkSessionRef.current, now)) {
        endSilentPointer()
        return
      }
      const capturedId = lastCapturedPointerIdRef.current
      if (activePointerRef.current !== null || activeStrokeRef.current) return
      if (capturedId === null) return
      scrub(capturedId)
      clearInkCursor()
      releaseStuckInputFocus(boardRef.current)
    }
    window.addEventListener('pointermove', onWindowPointerMove, true)
    window.addEventListener('pointerup', onWindowPointerEnd, true)
    window.addEventListener('pointercancel', onWindowPointerEnd, true)
    window.addEventListener('lostpointercapture', onWindowPointerEnd, true)
    window.addEventListener('gotpointercapture', onGotCapture, true)
    window.addEventListener('pointerdown', onWindowPointerDown, true)
    window.addEventListener('wheel', onWheel, { capture: true, passive: true })
    window.addEventListener('blur', onWindowBlur)
    document.addEventListener('visibilitychange', onVisibility)
    const watchdog = window.setInterval(onWatchdog, 280)
    return () => {
      window.removeEventListener('pointermove', onWindowPointerMove, true)
      window.removeEventListener('pointerup', onWindowPointerEnd, true)
      window.removeEventListener('pointercancel', onWindowPointerEnd, true)
      window.removeEventListener('lostpointercapture', onWindowPointerEnd, true)
      window.removeEventListener('gotpointercapture', onGotCapture, true)
      window.removeEventListener('pointerdown', onWindowPointerDown, true)
      window.removeEventListener('wheel', onWheel, true)
      window.removeEventListener('blur', onWindowBlur)
      document.removeEventListener('visibilitychange', onVisibility)
      window.clearInterval(watchdog)
      cancelFingerPanFling()
      releaseInkPointerCaptures(captureTargets(), lastCapturedPointerIdRef.current)
      releaseInkPointerCaptures(captureTargets(), activePointerRef.current)
      clearInkCursor()
    }
  }, [appendPointerEvent, cancelFingerPanFling, eraseAt, ensureWriteRoom, finishPointer, forceEndActivePointer, inline, inputActive, paintActiveStrokeNow, pointFromEvent, readShapeSnapProfile, releaseTabletPan, scheduleRedraw, trySnapActiveShape])

  const handleWheel = useCallback((event: React.WheelEvent) => {
    const policy = applyWheelInkPolicy({
      activePointerId: activePointerRef.current,
      captureId: lastCapturedPointerIdRef.current,
      lastContactAt: lastPenContactRef.current,
    }, event)
    if (inputActive && (activePointerRef.current !== null || lastCapturedPointerIdRef.current !== null || activeStrokeRef.current || inkSessionRef.current)) {
      forceEndActivePointer('view-gesture')
    }
    // Shared PaperView already handles sheet zoom in inline notes (text + pen).
    // Two-finger pan must reach the paper scroller even at zoom 1.
    if (paperView) {
      if (policy.pinch && event.cancelable) {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    if (!inputActive) return
    if (policy.preventDefault) {
      event.preventDefault()
      event.stopPropagation()
      const factor = zoomFactorFromWheel(event.deltaY, event.deltaMode, settings.viewZoomSpeed ?? 5)
      zoomBy(viewZoomRef.current * factor - viewZoomRef.current, { x: event.clientX, y: event.clientY })
    }
  }, [forceEndActivePointer, inputActive, paperView, settings.viewZoomSpeed, zoomBy])

  /**
   * An undo or redo drops the selection, and with it the handle or grip the pen last touched (it holds the keyboard
   * focus). Without a new owner the focus falls to the page and the next Ctrl+Z goes nowhere, so the board takes it back.
   */
  const keepBoardFocus = useCallback(() => {
    const board = boardRef.current
    const from = document.activeElement
    // The conversion card belongs to the board but stands outside its element; the step empties the card and its button goes.
    if (!board || !from || from === board || !(board.contains(from) || from.closest('.lw-conversion-panel'))) return
    window.setTimeout(() => {
      const active = document.activeElement
      if (!active || active === document.body || !active.isConnected || active.matches(':disabled')) board.focus({ preventScroll: true })
    }, 0)
  }, [])

  // The element with the focus can go at any moment (a button of the card is disabled or replaced when a reading ends).
  // The keys then reach the page itself, and the board the user last wrote on answers them.
  useEffect(() => {
    const board = boardRef.current
    if (!inputActive || !paneActive || !board) return
    const used = () => { lastUsedBoard = board }
    used()
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || !(event.ctrlKey || event.metaKey) || (event.target !== document.body && event.target !== document.documentElement)) return
      if (lastUsedBoard !== board || isModalOpen()) return
      const key = keyOf(event).toLowerCase()
      if (key !== 'z' && key !== 'y') return
      event.preventDefault()
      if (key === 'y' || event.shiftKey) redoNowRef.current()
      else undoNowRef.current()
      board.focus({ preventScroll: true })
    }
    board.addEventListener('focusin', used)
    board.addEventListener('pointerdown', used, true)
    window.addEventListener('keydown', onKey)
    return () => {
      board.removeEventListener('focusin', used)
      board.removeEventListener('pointerdown', used, true)
      window.removeEventListener('keydown', onKey)
      if (lastUsedBoard === board) lastUsedBoard = null
    }
  }, [inputActive, paneActive])

  // The pen was just put in hand (the pen button, Ctrl+D): its keys work at once, not only after the first stroke. The board
  // takes the focus only from the pen button and from the page itself; a field, a dialog or the other pane keeps it. The text
  // editor gives it up a moment after it was locked for the pen. The same when a text box is closed with Escape or Ctrl+Enter.
  useEffect(() => {
    if (!inputActive || !paneActive) return
    let frame = 0
    let left = 20
    const take = () => {
      const board = boardRef.current
      const active = document.activeElement
      if (!board || board.contains(active) || isModalOpen()) return
      if (!active || active === document.body || active.matches('[data-pen-mode]')) { board.focus({ preventScroll: true }); return }
      left -= 1
      if (left > 0 && active.closest('.cm-editor')) frame = window.requestAnimationFrame(take)
    }
    const again = () => {
      window.cancelAnimationFrame(frame)
      left = 20
      frame = window.requestAnimationFrame(take)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && !(event.key === 'Enter' && (event.ctrlKey || event.metaKey))) return
      if (event.target instanceof Element && event.target.closest('.note-text-field')) again()
    }
    again()
    document.addEventListener('keydown', onKey, true)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [inputActive, paneActive])

  // The open note was clicked in the list or its tab: the letters pressed there are this board's (lib/penKeysFromList).
  useEffect(() => {
    if (!inputActive || !paneActive) return
    const onKey = (event: KeyboardEvent) => {
      const board = boardRef.current
      if (!board || isModalOpen() || !isPenKeyFromList(event)) return
      event.preventDefault()
      event.stopPropagation()
      board.focus({ preventScroll: true })
      board.dispatchEvent(new KeyboardEvent('keydown', { key: event.key, code: event.code, shiftKey: event.shiftKey, repeat: event.repeat, bubbles: true, cancelable: true }))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [inputActive, paneActive])

  /** The step an undo (or redo) entry stands for moves to the entry on the other stack; its text leaves the note or comes back. */
  const stepConversionText = (from: InkStroke[], to: InkStroke[], direction: 'undo' | 'redo') => {
    const step = conversionStepsRef.current.get(from)
    if (!step) return
    conversionStepsRef.current.set(to, step)
    if (direction === 'undo') {
      textFirstRef.current = null
      // The files hold the ink or the text at every moment: the text goes when a save has the ink in it (takeTextOut).
      textAfterRef.current = [...textAfterRef.current, step]
      window.setTimeout(() => { if (mountedRef.current && dirtyRef.current) void saveLatestRef.current() }, 0)
      if (!step.cleared) return
      searchTranscriptRef.current = step.transcript
      transcriptUpdatedAtRef.current = step.transcriptAt
      return
    }
    // Taken back before its text had gone: the text simply stays.
    textAfterRef.current = textAfterRef.current.filter((item) => item !== step)
    step.text.redo()
    if (!step.cleared) return
    textFirstRef.current = step.text.save
    void step.text.save().catch(() => false)
    if (!handwritingStrokes(strokesRef.current).length) searchTranscriptRef.current = ''
  }

  /** The page with the ink of these undone conversions is in the file: their text leaves the note. */
  const takeTextOut = useCallback((steps: readonly ConversionStep[]) => {
    // A board that is gone does not know which note is open now: the text stays beside its ink.
    if (!mountedRef.current) return
    for (const step of steps) {
      if (!textAfterRef.current.includes(step)) continue
      textAfterRef.current = textAfterRef.current.filter((item) => item !== step)
      // An export that put the page back as it was undoes the undo as well: the step can be undone again then. (Not on the
      // redo side is no sign of that: a stroke drawn meanwhile empties it.)
      if (undoRef.current.some((entry) => conversionStepsRef.current.get(entry) === step)) continue
      if (!step.text.undo()) setNotice({ kind: 'info', text: 'Der eingefügte Text wurde inzwischen geändert und bleibt stehen.' })
    }
  }, [])

  /** The page with these bands is in the file again: the text boxes that held their titles go. */
  const takeTitlesOut = useCallback((titles: readonly (() => void)[]) => {
    if (!mountedRef.current) return
    for (const out of titles) {
      if (!titlesAfterRef.current.includes(out)) continue
      titlesAfterRef.current = titlesAfterRef.current.filter((item) => item !== out)
      out()
    }
  }, [])

  /** Undo and redo of an edit of the selected ink leave it selected; any other step drops the selection. */
  const editSelectionRef = useRef(false)
  editSelectionRef.current = tool === 'select' && selectionPurpose === 'edit' && Boolean(selectionRect) && !selectionMode
  const selectionThroughStep = (next: readonly InkStroke[]) => (
    editSelectionRef.current && !inkDragRef.current ? selectionAfterStep(strokesRef.current, next, selectedStrokeIndexesRef.current) : null
  )

  const undo = useCallback(() => {
    keepBoardFocus()
    if (pendingSolverTapRef.current) {
      window.clearTimeout(pendingSolverTapRef.current.timer)
      pendingSolverTapRef.current = null
      activeStrokeRef.current = null
      scheduleRedraw()
      return
    }
    if (onHistoryStepRef.current?.('undo') || heldRef.current) return
    const previous = undoRef.current.pop()
    if (!previous) {
      setNotice({ kind: 'info', text: 'Nichts rückgängig zu machen.' })
      return
    }
    const resizeStep = resizeStepsRef.current.get(previous)
    if (resizeStep) {
      const applied = applySectionShift(resizeStep)
      if (!applied) { pushInkUndoStep(undoRef.current, previous); return }
      const entry = snapshotStrokes(strokesRef.current)
      resizeStepsRef.current.set(entry, { ...resizeStep, deltaPx: -applied })
      redoRef.current.push(entry)
      updateHistoryState()
      return
    }
    const kept = selectionThroughStep(previous)
    clearRecognitionScope()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    const redoEntry = snapshotStrokes(strokesRef.current)
    redoRef.current.push(redoEntry)
    const foreignStep = foreignStepsRef.current.get(previous)
    if (foreignStep !== undefined) {
      foreignStepsRef.current.set(redoEntry, foreignStep)
      foreignEraseRef.current?.undo(foreignStep)
    }
    // Ends the nudge burst (the next nudge gets its own undo step).
    nudgeBurstRef.current = false
    window.clearTimeout(nudgeBurstTimerRef.current)
    strokesRef.current = snapshotStrokes(previous)
    swapLayerStep(previous, redoEntry, strokesRef.current)
    stepConversionText(previous, redoEntry, 'undo')
    selectedStrokeIndexesRef.current = kept ?? []
    selectionOriginRef.current = null
    selectionMovedRef.current = false
    setSelectionRect(kept && boundsOfInkIndexes(strokesRef.current, kept, inkExtentOf))
    setTokens([])
    setCorrection('')
    setAutomaticResult(null)
    bumpInkRevision()
    setDirty(true)
    updateHistoryState()
    fitPageToInk()
  }, [applySectionShift, bumpInkRevision, clearRecognitionScope, closeMathCorrectionSession, closeMathSolverSelection, fitPageToInk, keepBoardFocus, scheduleRedraw, setDirty, updateHistoryState])
  undoNowRef.current = undo

  const redo = useCallback(() => {
    keepBoardFocus()
    if (onHistoryStepRef.current?.('redo') || heldRef.current) return
    const next = redoRef.current.pop()
    if (!next) {
      setNotice({ kind: 'info', text: 'Nichts wiederherzustellen.' })
      return
    }
    const resizeStep = resizeStepsRef.current.get(next)
    if (resizeStep) {
      const applied = applySectionShift(resizeStep)
      if (!applied) { redoRef.current.push(next); return }
      const entry = snapshotStrokes(strokesRef.current)
      resizeStepsRef.current.set(entry, { ...resizeStep, deltaPx: -applied })
      undoRef.current.push(entry)
      updateHistoryState()
      return
    }
    const kept = selectionThroughStep(next)
    clearRecognitionScope()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    const undoEntry = snapshotStrokes(strokesRef.current)
    undoRef.current.push(undoEntry)
    const foreignStep = foreignStepsRef.current.get(next)
    if (foreignStep !== undefined) {
      foreignStepsRef.current.set(undoEntry, foreignStep)
      foreignEraseRef.current?.redo(foreignStep)
    }
    // Ends the nudge burst (the next nudge gets its own undo step).
    nudgeBurstRef.current = false
    window.clearTimeout(nudgeBurstTimerRef.current)
    strokesRef.current = snapshotStrokes(next)
    swapLayerStep(next, undoEntry, strokesRef.current)
    stepConversionText(next, undoEntry, 'redo')
    selectedStrokeIndexesRef.current = kept ?? []
    selectionOriginRef.current = null
    selectionMovedRef.current = false
    setSelectionRect(kept && boundsOfInkIndexes(strokesRef.current, kept, inkExtentOf))
    setTokens([])
    setCorrection('')
    setAutomaticResult(null)
    bumpInkRevision()
    setDirty(true)
    updateHistoryState()
    fitPageToInk()
  }, [applySectionShift, bumpInkRevision, clearRecognitionScope, closeMathCorrectionSession, closeMathSolverSelection, fitPageToInk, keepBoardFocus, setDirty, updateHistoryState])
  redoNowRef.current = redo

  const clear = useCallback(() => {
    if (heldRef.current || insertStep.running || (!strokesRef.current.length && !sectionsRef.current.length)) return
    clearRecognitionScope()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    // Collapsed bodies come back first so the snapshot below holds every stroke of the page (and folded pictures show).
    beginSectionPictures()
    for (const section of sectionsRef.current) {
      if (!section.collapsed) continue
      revealSectionPictures(section)
      const sheet = growSheetBy(section.hidden?.heightPx ?? 0)
      strokesRef.current = expandSection(strokesRef.current, sectionsRef.current, section, sheet, forEachTrackedStroke, cloneSectionStroke)
    }
    strokesRef.current = finishSectionPictures(strokesRef.current)
    // Two steps: the first undo brings the ink back, the next one the bands with their titles.
    if (sectionsRef.current.length) shiftSectionAsStep({ sectionId: '', deltaPx: 1, bands: sectionsRef.current.map((section) => section.id) })
    setSectionPlacing(null)
    pushInkUndoStep(undoRef.current, snapshotStrokes(strokesRef.current))
    endInkRedo()
    strokesRef.current = []
    setTokens([])
    setCorrection('')
    setAutomaticResult(null)
    searchTranscriptRef.current = ''
    transcriptUpdatedAtRef.current = null
    bumpInkRevision()
    setDirty(true)
    updateHistoryState()
    fitPageToInk()
  }, [beginSectionPictures, bumpInkRevision, clearRecognitionScope, cloneSectionStroke, closeMathCorrectionSession, closeMathSolverSelection, finishSectionPictures, fitPageToInk, forEachTrackedStroke, growSheetBy, revealSectionPictures, setDirty, shiftSectionAsStep, updateHistoryState])

  /** Scrolls the sheet so the rows `top`..`bottom` (0-1 of the sheet) are on screen; a block taller than the view shows its start. */
  const revealInsertedInk = useCallback((top: number, bottom: number) => {
    if (!inline) return
    // Two frames: the page grow and the slice move of the insert settle first.
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      const paper = resolvePaperElement()
      const scroller = paper?.closest('.unified-note-view') as HTMLElement | null
      if (!paper || !scroller) return
      const paperBox = paper.getBoundingClientRect()
      const view = scroller.getBoundingClientRect()
      const blockTop = paperBox.top + top * paperBox.height
      const blockBottom = paperBox.top + bottom * paperBox.height
      const margin = Math.min(72, view.height * 0.1)
      if (blockTop >= view.top + margin / 2 && blockBottom <= view.bottom - margin / 2) return
      const fits = blockBottom - blockTop <= view.height - margin * 2
      // A block that fits is centred; a longer one starts a margin below the top edge.
      const wanted = fits ? view.top + (view.height - (blockBottom - blockTop)) / 2 : view.top + margin
      scroller.scrollTop += blockTop - wanted
      scroller.dispatchEvent(new Event('scroll'))
    }))
  }, [inline, resolvePaperElement])

  const insertSynthesizedHandwriting = useCallback((
    generatedStrokes: SynthesizedInkStroke[],
    result: HandwritingSynthesisResult,
  ) => {
    if (!generatedStrokes.length || inkRefused(notePath)) return
    const nextHeight = Math.max(sourceHeightRef.current, result.pageHeight || sourceHeightRef.current)
    const nextWidth = Math.max(sourceWidthRef.current, result.pageWidth || sourceWidthRef.current)
    if (nextHeight > sourceHeightRef.current || nextWidth > sourceWidthRef.current) {
      setPageExtent(nextHeight, nextWidth)
    }
    clearRecognitionScope()
    pushInkUndoStep(undoRef.current, snapshotStrokes(strokesRef.current))
    endInkRedo()
    strokesRef.current = [
      ...strokesRef.current,
      ...generatedStrokes.map(stroke => ({ ...stroke, points: stroke.points.map(point => ({ ...point, x: point.x * result.pageWidth / nextWidth, y: point.y * result.pageHeight / nextHeight })) })),
    ]
    setTokens([])
    setCorrection('')
    setAutomaticResult(null)
    searchTranscriptRef.current = [searchTranscriptRef.current, result.normalizedText.trim()]
      .filter(Boolean)
      .join('\n')
    transcriptUpdatedAtRef.current = new Date().toISOString()
    indexedStrokeCountRef.current = handwritingStrokes(strokesRef.current).length
    transcriptNeedsFullRebuildRef.current = false
    bumpInkRevision({ updateTranscript: false })
    setDirty(true)
    updateHistoryState()
    scheduleRedraw()
    setTextToHandwritingOpen(false)
    // The text goes below the last ink: on a page zoomed in and scrolled elsewhere that is off screen. Bring it into view
    // (the zoom stays, the text has the size of the sheet at every zoom).
    let insertedTop = 1
    let insertedBottom = 0
    for (const stroke of generatedStrokes) {
      for (const point of stroke.points) {
        const y = point.y * result.pageHeight / nextHeight
        if (y < insertedTop) insertedTop = y
        if (y > insertedBottom) insertedBottom = y
      }
    }
    if (insertedBottom >= insertedTop) revealInsertedInk(insertedTop, insertedBottom)
    setNotice({
      kind: 'success',
      text: `${result.glyphCount} Zeichen als persönliche Handschrift eingefügt${result.connectionCount ? ` · ${result.connectionCount} natürliche Verbindungen` : ''}.`,
    })
    fitPageToInk()
  }, [bumpInkRevision, clearRecognitionScope, fitPageToInk, revealInsertedInk, scheduleRedraw, setDirty, setPageExtent, updateHistoryState])

  /** The page without the handwriting that this stroke scribbles out; null for a stroke that is none of that. */
  const scribbledOver = (page: InkStroke[], stroke: InkStroke) => {
    const writing = page.filter((one) => isHandwritingStroke(one) && !strokeIsLayerProtected(one))
    const erased = detectScribbleErase(stroke, writing, { width: sourceWidthRef.current, height: sourceHeightRef.current }, settings.scribbleEraseSensitivity)
    if (!erased) return null
    const gone = new Set(erased.indexes.map((index) => writing[index]))
    return page.filter((one) => !gone.has(one))
  }

  /** What was drawn on the board before this one, after its page was written: it joins the page that was loaded, and is saved. */
  joinCarriedInkRef.current = (own) => {
    // Taken from the app, they are only here: not by a board whose page is not read yet, or could not be.
    if (!inkReadyRef.current || inkLoadFailedRef.current) return
    const carried = own ?? takeCarriedInkRef.current?.()
    if (!carried) return
    settleLoadedPdfInkRef.current()
    const before = new Set(strokesRef.current)
    const { strokes, steps } = withCarriedInk(strokesRef.current, carried, inkFrame(), Boolean(resolvePaperElement()?.classList.contains('is-pdf-note')), storedFrame(), scribbledOver)
    for (const step of steps) pushInkUndoStep(undoRef.current, step)
    endInkRedo()
    strokesRef.current = strokes
    indexedStrokeCountRef.current = Math.min(indexedStrokeCountRef.current, handwritingStrokes(strokes).length)
    bumpInkRevision()
    setDirty(true)
    updateHistoryState()
    // Written left of the sheet or above it: paper is added there, as under a pen.
    const page = sheetPx()
    const onPdf = Boolean(resolvePaperElement()?.classList.contains('is-pdf-note'))
    const room = onPdf ? null : roomFor(strokes.filter((stroke) => !before.has(stroke)), { w: page.width, h: page.height })
    if (room && (room.padX || room.padY)) {
      const padX = room.padX && mayGrowLeft(room.padX) ? room.padX : 0
      if (padX || room.padY) setPageExtent(page.height + room.padY, page.width + padX, padX, room.padY)
    }
    fitPageToInk()
  }

  const drawingPayload = useCallback((includeImage = false): DrawingSavePayload => {
    // Refs, not state: a grow in an effect and a save in the same commit (the
    // unmount save of a closing board) must see the box the strokes were just
    // remapped to. The sheet box, not the page: the page follows the sheet one
    // layout effect later, and strokes are 0–1 of the sheet in between.
    const page = savedInkPage(
      { width: sourceWidthRef.current, height: sourceHeightRef.current },
      paintedLayoutRef.current,
    )
    let imageData: string | undefined
    if (includeImage) {
      const exportKey = [inkRevisionRef.current, paperStyle, clampPaperSquareMm(settings.paperSquareMm), settings.smoothing, page.width, page.height].join(':')
      imageData = exportCacheRef.current?.key === exportKey ? exportCacheRef.current.imageData : undefined
      if (!imageData) {
      const exportCanvas = document.createElement('canvas')
      exportCanvas.width = page.width * EXPORT_SCALE
      exportCanvas.height = page.height * EXPORT_SCALE
      renderDocument(
        exportCanvas,
        strokesRef.current,
        paperStyle,
        settings.smoothing,
        exportCanvas.width,
        exportCanvas.height,
        true,
        page.width,
        FULL_INK_WINDOW,
        0,
        null,
        settings.paperSquareMm,
      )
      imageData = exportCanvas.toDataURL('image/png')
      exportCacheRef.current = { key: exportKey, imageData }
      }
    }
    const now = new Date().toISOString()
    // Section moves and resizes are replayed from an in-memory step that a reopened note does not have: keep
    // only the history after the newest one, so Ctrl+Z never spends a step that moves nothing.
    // An emptied page always stores a step, or Main takes it for a page that never loaded and keeps the old file.
    // A conversion that left the ink on the page changed the text only: reopened, its step would do nothing either.
    // Taking a band off moves no ink either.
    const changesInk = (entry: InkStroke[]) => conversionStepsRef.current.get(entry)?.cleared !== false && !resizeStepsRef.current.get(entry)?.bands
    // Redone in a reopened note, a conversion would take the ink away without bringing its text: it and what came after it are not stored.
    const redoable = redoRef.current.slice(redoRef.current.reduce((from, entry, index) => (conversionStepsRef.current.get(entry)?.cleared ? index + 1 : from), 0))
    const inkHistory = encodePersistedInkHistory(strokesRef.current, undoRef.current.filter(changesInk), redoable.filter(changesInk), (entry) => resizeStepsRef.current.has(entry))
    // PDF notes: the page column the ink is placed against. Pages not measured since the load: the ink is still
    // where the loaded page had it, so is its layout.
    const pdfSaved = pdfSavedInkRef.current
    const pdfLayout = pdfSaved
      ? pdfSheetLayoutOf(pdfSaved.ink)
      : pdfSheetFrameRef.current ? pdfSheetLayoutRecord(pdfSheetFrameRef.current, page.width) : null
    const drawing: DrawingDocument = {
      schemaVersion: 1,
      title,
      paperStyle,
      sourceWidth: page.width,
      sourceHeight: page.height,
      sourceOriginX: sourceOriginXRef.current,
      sourceOriginY: sourceOriginYRef.current,
      overlayQuality: INK_MIN_INLINE_QUALITY,
      overlayQualityZoom: INK_MAX_VIEW_QUALITY_ZOOM,
      createdAt: createdAtRef.current,
      updatedAt: now,
      strokes: strokesRef.current,
      searchTranscript: searchTranscriptRef.current,
      transcriptMode: 'text-and-math',
      transcriptUpdatedAt: transcriptUpdatedAtRef.current ?? undefined,
      recognitionPreference: mode,
      detectedRecognitionMode: activeMode,
      mathSolverEnabled,
      mathSolverHistory: mathSolverHistoryRef.current,
      sections: sectionsRef.current.length || sectionLeftoversRef.current ? serializeSections(sectionsRef.current, sectionLeftoversRef.current) : undefined,
      ...(inkHistory ? { inkHistory } : {}),
      ...(pdfLayout ? { pdfLayout } : {}),
      ...constructionLayerFields(layersRef.current, activeLayerRef.current, strokesRef.current),
    }
    return {
      id: drawingIdRef.current,
      title,
      imageData,
      drawingJson: drawingDocumentJson(withInkHistoryMark(drawing, savedStrokeMark)),
      ...(inkVersionRef.current === undefined ? {} : { inkBase: inkVersionRef.current }),
      inkSummary: summarizeInkStrokes(strokesRef.current, page.width, page.height),
      ...(boardKey === undefined ? {} : { boardKey }),
      ...boardNote,
      pageKey,
      ...(pageHoldsRef.current.length ? { pageHolds: pageHoldsRef.current } : {}),
      ...(mountedRef.current ? {} : { late: true }),
    }
  }, [activeMode, boardKey, boardNote, mathSolverEnabled, mode, pageKey, paperStyle, settings.paperSquareMm, settings.smoothing, title])

  drawingPayloadRef.current = drawingPayload

  /** A record exists once the page was loaded from the note or written by this board. */
  const inkRecordExists = useCallback(() => (
    Boolean(drawingIdRef.current) || loadedDrawingIdRef.current !== undefined
  ), [])

  /**
   * Write the page and adopt the id the app assigned. The snapshot is noted
   * first: the app updates the session (which echoes it back as the board's
   * document) before the save resolves.
   */
  const writeInkPage = useCallback(async (payload: DrawingSavePayload) => {
    authoredSaveRef.current = { id: payload.id || null, drawingJson: payload.drawingJson }
    authoredScaleRef.current = { ...frameScaleRef.current }
    pagesSavedRef.current = [...pagesSavedRef.current.slice(-3), { drawingJson: payload.drawingJson, scale: authoredScaleRef.current }]
    const writing = onSaveDrawing(payload)
    inkWriteRef.current = writing.catch(() => undefined)
    const result = await writing
    if (result && typeof result === 'object' && 'id' in result && typeof result.id === 'string') {
      authoredSaveRef.current = { id: result.id, drawingJson: payload.drawingJson }
      drawingIdRef.current = result.id
    }
    // Only when it is still the page this save was made from: another one can have been taken in meanwhile.
    if (result && typeof result === 'object' && 'inkVersion' in result && typeof result.inkVersion === 'string' && inkVersionRef.current === payload.inkBase) inkVersionRef.current = result.inkVersion
    // The file has the strokes of a page that still waits here, beside ours: the host brings that file, so the older page is not taken any more.
    if (result && typeof result === 'object' && 'arrivedInk' in result && result.arrivedInk) window.clearTimeout(externalInkTimerRef.current)
    return result
  }, [onSaveDrawing])

  const waitForCanvasExport = useCallback(async () => {
    while (exportingCanvasRef.current) {
      const pending = exportGateRef.current
      // A picture that takes long, or never ends, gives the sheet back, as it does for a stroke.
      const giveBack = giveSheetBackRef.current
      const timer = window.setTimeout(() => { if (giveSheetBackRef.current === giveBack) giveBack() }, SHEET_SAVE_WAIT_MS)
      try { await pending } finally { window.clearTimeout(timer) }
      if (pending === exportGateRef.current && exportingCanvasRef.current) {
        await new Promise<void>((resolve) => { window.setTimeout(resolve, 16) })
      }
    }
  }, [])

  const finishCanvasExport = useCallback(() => {
    // Only with the model back: an export that ends late must not end the one after it.
    if (!restoringCanvasRef.current) return
    const paper = resolvePaperElement()
    const scroller = paper?.closest('.unified-note-view') as HTMLElement | null
    const plane = paper?.closest('.paper-sheet-plane') as HTMLElement | null
    const transform = exportPlaneTransformRef.current
    if (plane && transform) {
      if (transform.transform) plane.style.transform = transform.transform
      else plane.style.removeProperty('transform')
      if (transform.origin) plane.style.transformOrigin = transform.origin
      else plane.style.removeProperty('transform-origin')
    }
    applyInkExtentStyles(sourceHeightRef.current, sourceWidthRef.current)
    if (paper) void paper.offsetHeight
    const scroll = exportScrollRef.current
    if (scroller && scroll && scroller.isConnected) {
      scroller.scrollTop = scroll.top
      scroller.scrollLeft = scroll.left
    }
    restoringCanvasRef.current = false
    exportingCanvasRef.current = false
    exportReleaseRef.current()
    // The model is back: what arrived from other people meanwhile joins it now, before any waiting save builds its payload.
    const arrived = afterExportRef.current
    afterExportRef.current = []
    if (!mountedRef.current) return
    for (const apply of arrived) apply()
    committedCanvasDirtyRef.current = true
    canvasQualityKeyRef.current = ''
    updateHistoryState()
    redraw(true)
    syncInkWindow(true)
    if (pendingInkPointerRef.current.length) window.setTimeout(() => flushPendingInkRef.current(), 0)
  }, [applyInkExtentStyles, redraw, resolvePaperElement, syncInkWindow, updateHistoryState])

  /**
   * The sheet as it looks on the page, with every section open. The live
   * model is put back before this resolves. A save waits until
   * `finishCanvasExport`, after the editor has restored heading folds.
   */
  const runOpenSheet = useCallback(async <T,>(
    pdfTitle?: string,
    sheetWork?: (sheet: { paper: HTMLElement; cssWidth: number; cssHeight: number }) => Promise<T | null>,
    /** When the sheet work fails, paint the page picture instead (PDF only). */
    pictureFallback = false,
  ): Promise<T | null> => {
    // A stroke under the pen is in no copy of the page yet: putting the copy back would drop it.
    if (exportingCanvasRef.current || activeStrokeRef.current) return null
    // A dot that waits for its second tap belongs to the page: later it would come onto the copy that is thrown away.
    commitPendingSolverTap()
    const paper = resolvePaperElement()
    const scroller = paper?.closest('.unified-note-view') as HTMLElement | null
    if (!paper || !scroller) return null
    const clone = <T,>(value: T): T => structuredClone(value)
    // The clones below are new arrays, so the WeakMaps keyed on the old history entries would forget their steps.
    const stepsOf = (stack: InkStroke[][]) => stack.map((entry) => ({
      // Copied like the ink: the export lays the sheet out anew, and the held bands move along with it.
      resize: (() => {
        const step = resizeStepsRef.current.get(entry)
        return step && { ...step, held: clone(step.held) }
      })(),
      foreign: foreignStepsRef.current.get(entry),
      conversion: conversionStepsRef.current.get(entry),
    }))
    const heldInk = selectedStrokeIndexesRef.current
    const undoSteps = stepsOf(undoRef.current)
    const redoSteps = stepsOf(redoRef.current)
    const saved = (() => {
      try {
        return {
          strokes: clone(strokesRef.current),
          sections: clone(sectionsRef.current),
          undo: clone(undoRef.current),
          redo: clone(redoRef.current),
          width: sourceWidthRef.current,
          height: sourceHeightRef.current,
          originX: sourceOriginXRef.current,
          originY: sourceOriginYRef.current,
          painted: { w: paintedLayoutRef.current.w, h: paintedLayoutRef.current.h },
          pendingGrow: clone(pendingGrowRemapRef.current),
          links: clone(noteLinksRef.current),
          fields: clone(textFieldsRef.current),
          indexed: indexedStrokeCountRef.current,
          transcript: searchTranscriptRef.current,
          transcriptAt: transcriptUpdatedAtRef.current,
          transcriptFull: transcriptNeedsFullRebuildRef.current,
          ruler: clone(rulerPoseRef.current),
          setSquare: clone(setSquarePoseRef.current),
          compass: clone(compassPoseRef.current),
          dirty: dirtyRef.current,
        }
      } catch {
        return null
      }
    })()
    if (!saved) return null
    let released = false
    exportGateRef.current = new Promise<void>((resolve) => {
      exportReleaseRef.current = () => {
        if (released) return
        released = true
        resolve()
      }
    })
    exportingCanvasRef.current = true
    restoringCanvasRef.current = false
    let given = false
    exportScrollRef.current = { top: scroller.scrollTop, left: scroller.scrollLeft }
    const plane = paper.closest('.paper-sheet-plane') as HTMLElement | null
    exportPlaneTransformRef.current = {
      transform: plane?.style.transform ?? '',
      origin: plane?.style.transformOrigin ?? '',
    }
    const sameJson = (left: unknown, right: unknown) => {
      try {
        return JSON.stringify(left) === JSON.stringify(right)
      } catch {
        return false
      }
    }
    const restoreModel = () => {
      if (visualGrowFrameRef.current !== null) {
        cancelAnimationFrame(visualGrowFrameRef.current)
        visualGrowFrameRef.current = null
      }
      cancelInkPaint()
      inkBufferRef.current?.release()
      strokesRef.current = saved.strokes
      selectedStrokeIndexesRef.current = heldInk
      sectionsRef.current = saved.sections
      undoRef.current = saved.undo
      redoRef.current = saved.redo
      const rekey = (stack: InkStroke[][], steps: typeof undoSteps) => stack.forEach((entry, index) => {
        const step = steps[index]
        if (!step) return
        if (step.resize) resizeStepsRef.current.set(entry, step.resize)
        if (step.foreign !== undefined) foreignStepsRef.current.set(entry, step.foreign)
        if (step.conversion) conversionStepsRef.current.set(entry, step.conversion)
      })
      rekey(saved.undo, undoSteps)
      rekey(saved.redo, redoSteps)
      sourceWidthRef.current = saved.width
      sourceHeightRef.current = saved.height
      sourceOriginXRef.current = saved.originX
      sourceOriginYRef.current = saved.originY
      paintedLayoutRef.current = saved.painted
      pendingGrowRemapRef.current = saved.pendingGrow
      indexedStrokeCountRef.current = saved.indexed
      searchTranscriptRef.current = saved.transcript
      transcriptUpdatedAtRef.current = saved.transcriptAt
      transcriptNeedsFullRebuildRef.current = saved.transcriptFull
      rulerPoseRef.current = saved.ruler
      setSquarePoseRef.current = saved.setSquare
      compassPoseRef.current = saved.compass
      dirtyRef.current = saved.dirty
      contextualLearningRunRef.current += 1
      canvasQualityKeyRef.current = ''
      committedCanvasDirtyRef.current = true
      if (!sameJson(noteLinksRef.current, saved.links)) onNoteLinksExtentRef.current?.(saved.links)
      noteLinksRef.current = saved.links
      if (!sameJson(textFieldsRef.current, saved.fields)) onTextFieldsExtentRef.current?.(saved.fields)
      textFieldsRef.current = saved.fields
      if (!mountedRef.current) return
      setSourceWidth(saved.width)
      setSourceHeight(saved.height)
      setSections(saved.sections)
      setRulerPose(saved.ruler)
      setSetSquarePose(saved.setSquare)
      setCompassPose(saved.compass)
      setIsDirty(saved.dirty)
      applyInkExtentStyles(saved.height, saved.width)
    }
    const giveBack = () => {
      if (!given) restoreModel()
      given = true
      restoringCanvasRef.current = true
    }
    giveSheetBackRef.current = () => {
      if (!exportingCanvasRef.current) return
      giveBack()
      finishCanvasExport()
    }
    try {
      const deadline = performance.now() + 20_000
      while (!inkReadyRef.current && performance.now() < deadline) {
        await new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()) })
      }
      if (!inkReadyRef.current || !mountedRef.current) return null
      if (plane && viewRotationRef.current !== 0) plane.style.transform = 'none'
      for (let guard = 0; guard < 400; guard += 1) {
        if (activeStrokeRef.current) break
        const collapsed = sectionsRef.current.find((section) => section.collapsed)
        if (!collapsed) break
        const id = collapsed.id
        toggleSection(id)
        if (sectionsRef.current.find((section) => section.id === id)?.collapsed) break
      }
      await waitForPaperPaint()
      const fontsReady = document.fonts?.ready
      if (fontsReady) await fontsReady.catch(() => undefined)
      void paper.offsetHeight
      const cssWidth = Math.max(1, paper.offsetWidth)
      const cssHeight = Math.max(1, paper.offsetHeight)
      const scale = cssWidth * 2 <= 4096 ? 2 : 1
      const pixelCap = Math.max(1, Math.floor(16384 / scale))
      const tileLimit = Math.max(1, Math.floor(4096 / scale))
      const viewBand = Math.max(320, scroller.clientHeight - 8)
      const opaque = (color: string) => {
        if (!color || color === 'transparent') return false
        const match = /rgba?\(([^)]+)\)/.exec(color)
        if (!match) return true
        const parts = match[1].split(/[,\s/]+/).filter(Boolean)
        const alpha = parts.length >= 4 ? Number(parts[3]) : 1
        return Number.isFinite(alpha) && alpha > 0
      }
      const paperColor = getComputedStyle(paper).backgroundColor
      const planeColor = plane ? getComputedStyle(plane).backgroundColor : ''
      const scrollerColor = getComputedStyle(scroller).backgroundColor
      const fill = opaque(paperColor) ? paperColor : opaque(planeColor) ? planeColor : opaque(scrollerColor) ? scrollerColor : '#ffffff'
      if (sheetWork) {
        let built: T | null = null
        try {
          built = await sheetWork({ paper, cssWidth, cssHeight })
        } catch (error) {
          if (!pictureFallback) throw error
          console.error('Vektor-Export fehlgeschlagen, die Seite wird als Bild exportiert.', error)
        }
        // Strokes have come onto the sheet since: this is no picture of one state of it.
        if (given) return null
        if (built || !pictureFallback) return built
      }
      const pages: CanvasPdfPage[] = []
      let y = 0
      while (y < cssHeight - 0.5 && pages.length < 200) {
        if (given) return null
        const regionH = Math.min(cssHeight - y, viewBand, pixelCap)
        if (!(regionH > 0)) break
        scrollPaperTo(paper, scroller, y)
        await waitForPaperPaint()
        if (given) return null
        const pixelW = Math.max(1, Math.round(cssWidth * scale))
        const pixelH = Math.max(1, Math.round(regionH * scale))
        const canvas = document.createElement('canvas')
        canvas.width = pixelW
        canvas.height = pixelH
        const context = canvas.getContext('2d', { willReadFrequently: true })
        if (!context) return null
        context.fillStyle = fill
        context.fillRect(0, 0, pixelW, pixelH)
        const overs: Array<{ image: HTMLCanvasElement; dx: number }> = []
        for (let x = 0; x < cssWidth - 0.5; x += tileLimit) {
          const tileW = Math.min(tileLimit, cssWidth - x)
          const layers = await rasterizePaperLayers(paper, { x, y, width: tileW, height: regionH }, scale)
          const dx = Math.round(x * scale)
          context.drawImage(layers.under, dx, 0)
          overs.push({ image: layers.over, dx })
        }
        const ink = document.createElement('canvas')
        ink.width = pixelW
        ink.height = pixelH
        renderDocument(
          ink,
          strokesRef.current,
          paperStyle,
          settings.smoothing,
          pixelW,
          pixelH,
          false,
          sourceWidthRef.current,
          { y0: y / cssHeight, y1: (y + regionH) / cssHeight },
          cssWidth,
          null,
          clampPaperSquareMm(settings.paperSquareMm),
        )
        context.setTransform(1, 0, 0, 1, 0, 0)
        context.drawImage(ink, 0, 0)
        for (const over of overs) context.drawImage(over.image, over.dx, 0)
        let rgba: Uint8Array | null = null
        try {
          rgba = new Uint8Array(context.getImageData(0, 0, pixelW, pixelH).data)
        } catch {
          context.setTransform(1, 0, 0, 1, 0, 0)
          context.fillStyle = fill
          context.fillRect(0, 0, pixelW, pixelH)
          context.drawImage(ink, 0, 0)
          try {
            rgba = new Uint8Array(context.getImageData(0, 0, pixelW, pixelH).data)
          } catch {
            return null
          }
        }
        if (!rgba) return null
        pages.push({ width: pixelW, height: pixelH, rgba })
        y += regionH
      }
      if (!pages.length) return null
      return await pdfFromRgbaPages(pages, pdfTitle || title) as T
    } catch {
      return null
    } finally {
      if (!given) {
        giveBack()
        requestAnimationFrame(() => {
          requestAnimationFrame(() => finishCanvasExport())
        })
      }
    }
  }, [applyInkExtentStyles, cancelInkPaint, commitPendingSolverTap, finishCanvasExport, paperStyle, resolvePaperElement, settings.paperSquareMm, settings.smoothing, title, toggleSection])

  const exportOpenCanvas = useCallback((pdfTitle?: string) => runOpenSheet<Uint8Array>(pdfTitle), [runOpenSheet])

  /** Stroke list as the screen paints it: stamps carry their path data. */
  const exportStrokes = useCallback(() => strokesRef.current.map((stroke) => ({ ...stroke, symbolPaths: placedSymbolPaths(stroke) })), [])

  const exportInkDocument = useCallback((format: 'pdf' | 'docx', options: NoteExportOptions, documentTitle?: string, worksheets?: readonly WorksheetExportItem[]) => runOpenSheet<Uint8Array>(title, async ({ paper, cssWidth, cssHeight }) => {
    const { buildInkDocument } = await import('../lib/noteExport/inkDocument')
    return buildInkDocument(format, options, {
      paper,
      title: documentTitle ?? title,
      width: cssWidth,
      height: cssHeight,
      strokes: exportStrokes(),
      fields: textFieldsRef.current,
      smoothing: settings.smoothing,
      paperStyle,
      squareMm: clampPaperSquareMm(settings.paperSquareMm),
      worksheets,
    })
  }, format === 'pdf'), [exportStrokes, paperStyle, runOpenSheet, settings.paperSquareMm, settings.smoothing, title])

  const exportPdfNoteMarks = useCallback(() => runOpenSheet<PdfNoteMarksSnapshot>(title, async ({ paper }) => {
    const { capturePdfNoteMarks } = await import('../lib/noteExport/sheetCapture')
    return capturePdfNoteMarks(paper, textFieldsRef.current, { strokes: exportStrokes(), smoothing: settings.smoothing })
  }), [exportStrokes, runOpenSheet, settings.smoothing, title])

  /** A page whose ink became text again (redo) is only written once that text is on disk. */
  const saveTextFirst = useCallback(async () => {
    const textFirst = textFirstRef.current
    if (!textFirst) return
    if (!await textFirst()) throw new Error('Der eingefügte Text ist noch nicht gespeichert.')
    if (textFirstRef.current === textFirst) textFirstRef.current = null
  }, [])

  /** `butPen`: a pen stroke under way does not count, it is carried. */
  const handAtWork = useCallback((butPen = false) => Boolean((activePointerRef.current !== null || activeStrokeRef.current) && !(butPen && activeStrokeRef.current && gestureToolRef.current === 'pen')
    || inkDragRef.current || pendingInkPointerRef.current.length), [])

  /** Waits while the app writes the page itself. False: this board has been replaced by what it wrote. */
  const mayWriteInk = useCallback(async () => {
    while (heldRef.current && !handedOverRef.current) await heldRef.current.ended
    return !handedOverRef.current
  }, [])

  useEffect(() => { void refreshFamdOwner(notePath) }, [notePath])
  const toldUnsavedRef = useRef(false)

  const saveDrawing = useCallback((insertAfterSave: boolean, silent = false) => {
    // Every board save comes through here: autosave, unmount, retry, the
    // buttons, and the transcript pass. None may write a page that is still
    // loading or failed to load over the stored one.
    if (inkLoadBlocksSave()) {
      if (!silent && inkLoadFailedRef.current) {
        setNotice({ kind: 'error', text: 'Die gespeicherte Zeichnung konnte nicht gelesen werden.' })
      }
      return Promise.resolve()
    }
    if (handedOverRef.current) return Promise.resolve()
    if (!inkPagePersists(strokesRef.current.length, inkRecordExists())) return Promise.resolve()
    // Nothing the user did waits here, and the page belongs to another note or PDF of the name: there is nothing to write.
    if (!pageEditedRef.current && famdRefusalOf(notePath)) {
      setDirty(false)
      return Promise.resolve()
    }
    if (!silent) {
      queuedSaveCountRef.current += 1
      setIsSaving(true)
    }
    if (!silent) setNotice(null)

    const run = async () => {
      if (!await mayWriteInk()) return
      await waitForCanvasExport()
      // A hold can have begun during that wait: from here to the write nothing waits any more but a text that has to be in the file first.
      if (!await mayWriteInk()) return
      const savedRevision = revisionRef.current
      try {
        await saveTextFirst()
        // Queued behind an earlier write: a new page may have started loading since.
        if (inkLoadBlocksSave()) return
        const payload = drawingPayload(insertAfterSave)
        const [texts, titles] = [textAfterRef.current, titlesAfterRef.current]
        // Changes after this point belong to the next write: its wait starts now.
        dirtySinceRef.current = null
        const result = await writeInkPage(payload)
        toldUnsavedRef.current = false
        takeTextOut(texts)
        takeTitlesOut(titles)
        if (!mountedRef.current) {
          // The unmount save of a closing board: no state left to set, but the
          // host must learn the page is clean or it keeps guarding a saved page.
          if (revisionRef.current === savedRevision) {
            dirtyRef.current = false
            onDirtyChange?.(false)
          }
          return
        }
        if (revisionRef.current === savedRevision) setDirty(false)
        if (insertAfterSave) {
          const markdown = markdownFromSaveResult(result, title)
          if (!markdown) throw new Error('Die App hat keinen Bildpfad für die gespeicherte Handschrift-Seite zurückgegeben.')
          const inserted = onInsertMarkdown(markdown)
          if (!inserted) {
            throw new Error('Die Seite wurde gespeichert, konnte aber in keine geöffnete Notiz eingefügt werden.')
          }
          // The cleared page is dirty: the autosave writes it.
          if (!settings.keepDrawingAfterInsert) {
            insertingRef.current += 1
            try {
              if (await inserted.save() && mountedRef.current) clear()
            } finally { insertingRef.current -= 1 }
          }
          setNotice({ kind: 'success', text: 'Handschrift-Seite gespeichert und in die Notiz eingefügt.' })
        } else if (!silent) {
          setNotice({ kind: 'success', text: 'Handschrift-Seite sicher im Vault gespeichert.' })
        }
      } catch (error) {
        if (mountedRef.current && !silent && !isAnotherNote(error)) {
          setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Handschrift-Seite konnte nicht gespeichert werden.' })
        }
        // Another note has the name of this board's: the host sets its page aside and says so.
        if (silent && isAnotherNote(error) && mountedRef.current) return
        if (silent) {
          console.error('Automatisches Speichern der Handschrift-Seite fehlgeschlagen.', error)
          // This board is gone and tries nothing again: whoever is still there keeps the page.
          if (!mountedRef.current && dirtyRef.current) onUnsavedInkRef.current?.(drawingPayload(), 'failed')
          // A failed autosave must never stay invisible: the page stays dirty,
          // the writer sees it, and the board tries again on its own.
          if (mountedRef.current) {
            // A page past what a note file can hold fails every time: say so, and try again only slowly.
            const tooLarge = error instanceof Error && /zu groß zum Speichern/u.test(error.message)
            setNotice({
              kind: 'error',
              text: tooLarge
                ? 'Diese Seite ist zu groß zum Speichern (über 32 MB Handschrift). Teile die Notiz auf; deine Änderungen bleiben geöffnet.'
                : famdRefusalOf(notePath)?.text ?? 'Handschrift konnte nicht automatisch gespeichert werden – neuer Versuch folgt.',
            })
            // Once for each time it happens, not at every new try.
            if (!toldUnsavedRef.current) void tellUnsavedInk(notePath).then((told) => { toldUnsavedRef.current = told })
            if (saveRetryTimerRef.current !== null) window.clearTimeout(saveRetryTimerRef.current)
            saveRetryTimerRef.current = window.setTimeout(() => {
              saveRetryTimerRef.current = null
              if (mountedRef.current && dirtyRef.current) void saveLatestRef.current()
            }, tooLarge ? INK_SAVE_RETRY_DELAY_MS * 15 : INK_SAVE_RETRY_DELAY_MS)
          }
        }
      } finally {
        if (!silent) {
          queuedSaveCountRef.current = Math.max(0, queuedSaveCountRef.current - 1)
          if (mountedRef.current && queuedSaveCountRef.current === 0) setIsSaving(false)
        }
      }
    }

    const queued = saveQueueRef.current.catch(() => {}).then(run)
    saveQueueRef.current = queued
    return queued
  }, [clear, drawingPayload, inkLoadBlocksSave, inkRecordExists, mayWriteInk, notePath, onDirtyChange, onInsertMarkdown, saveTextFirst, setDirty, takeTextOut, takeTitlesOut, settings.keepDrawingAfterInsert, title, waitForCanvasExport, writeInkPage])

  useEffect(() => {
    saveLatestRef.current = () => saveDrawing(false, true)
  }, [saveDrawing])

  const liveStrokes = useCallback((): ReadonlySet<string> | null => {
    const live = liveInkRef.current
    if (!live || !liveAttachedRef.current || !liveNoteRef.current?.canWrite || inkHydratingRef.current || inkLoadPendingRef.current || inkLoadFailedRef.current) return null
    if (heldRef.current || insertingRef.current > 0 || textFirstRef.current || textAfterRef.current.length || pendingSolverTapRef.current || handAtWork() || exportingCanvasRef.current || restoringCanvasRef.current) return null
    return new Set(strokesRef.current.flatMap((stroke) => live.idOf(stroke) ?? []))
  }, [handAtWork])

  useImperativeHandle(forwardedRef, () => ({
    hold: async () => {
      // A page still being read has nothing of the user's yet; its saves are blocked until it is in.
      for (let waited = 0; (inkHydratingRef.current || inkLoadPendingRef.current) && waited < INK_FLUSH_RESTORE_WAIT_MS; waited += 50) await new Promise((resolve) => window.setTimeout(resolve, 50))
      if (heldRef.current || handedOverRef.current) return
      let end = () => {}
      const ended = new Promise<void>((resolve) => { end = resolve })
      const held = { ended, end, carried: [] as CarriedInk<InkStroke> }
      heldRef.current = held
      // The sheet changes its height under a stroke that began before the step, too.
      const paper = resolvePaperElement()
      if (activeStrokeRef.current) insertStep.drawn.add(activeStrokeRef.current)
      if (activeStrokeRef.current && paper?.offsetHeight) stepInkRef.current.set(activeStrokeRef.current, { w: paper.offsetWidth, h: paper.offsetHeight })
      try {
        // An erasure, a lasso or a move under way is let finish: its result belongs to the page that is saved here.
        for (let waited = 0; handAtWork(true) && waited < 10_000; waited += 20) await new Promise((resolve) => window.setTimeout(resolve, 20))
        await inkWriteRef.current
        await waitForCanvasExport()
        // Strokes that waited for the sheet belong to the page that is saved here.
        flushPendingInkRef.current()
        commitPendingSolverTap()
        await saveTextFirst()
        // Saved where they were drawn, also when the sheet changed its height since the last sample (keepStepInk).
        if (keepStepInk()) {
          bumpInkRevision()
          setDirty(true)
        }
        // Every stroke so far is in the page written now, or already in the file.
        held.carried = []
        if (inkLoadBlocksSave() || !dirtyRef.current || !inkPagePersists(strokesRef.current.length, inkRecordExists())) return
        const savedRevision = revisionRef.current
        const textAfter = textAfterRef.current
        const titlesAfter = titlesAfterRef.current
        await writeInkPage(drawingPayload())
        takeTextOut(textAfter)
        takeTitlesOut(titlesAfter)
        if (revisionRef.current === savedRevision) setDirty(false)
      } catch (error) {
        heldRef.current = null
        end()
        throw error
      }
    },
    held: () => Boolean(heldRef.current),
    release: () => {
      const held = heldRef.current
      if (!held) return
      heldRef.current = null
      // Still there: the note was not opened again after all, so this board goes on.
      if (mountedRef.current) handedOverRef.current = null
      held.end()
      if (dirtyRef.current && !handedOverRef.current) void saveLatestRef.current()
    },
    handOver: (carry) => {
      const held = heldRef.current
      if (!held) return
      commitPendingSolverTap()
      inkFrameRef.current = inkFrame()
      handedOverRef.current = carry
      insertStep.lasso = tool === 'select'
      window.clearTimeout(externalInkTimerRef.current)
      if (saveRetryTimerRef.current !== null) window.clearTimeout(saveRetryTimerRef.current)
      held.end()
    },
    pageKey,
    setAside: () => {
      const page = !inkLoadBlocksSave() && inkPagePersists(strokesRef.current.length, inkRecordExists()) ? drawingPayload() : null
      handedOverRef.current = () => undefined
      pageSetAside(pageKey)
      window.clearTimeout(externalInkTimerRef.current)
      if (saveRetryTimerRef.current !== null) window.clearTimeout(saveRetryTimerRef.current)
      setDirty(false)
      return page
    },
    inkName: () => (dirtyRef.current || handAtWork() || pendingInkPointerRef.current.length ? null : { pageKey, ...(inkVersionRef.current ? { inkBase: inkVersionRef.current } : {}) }),
    loadedDepth: () => (inkHydratingRef.current || inkLoadPendingRef.current ? null : loadedDepthRef.current),
    joinCarried: () => {
      if (keepStepInk()) {
        bumpInkRevision()
        setDirty(true)
      }
      stepInkRef.current.clear()
      if (!inkHydratingRef.current && !inkLoadPendingRef.current) joinCarriedInkRef.current()
    },
    leave: () => leaveRef.current(),
    replay: (gestures) => {
      const target = surfaceRef.current
      if (!target || !gestures.length) { for (const gesture of gestures) gesture.stop(); return }
      pendingInkPointerRef.current.push(...gestures.map((gesture) => Object.assign(gesture, { target })))
      onDirtyChangeRef.current?.(true)
      // Not ready yet: when its page is (`markInkReadyRef`).
      flushPendingInkRef.current()
    },
    penDown: () => handAtWork(),
    penRests: () => penRestsOn(pausedInkRef.current?.pointer, performance.now()),
    closeTopPanel: () => closeTopPanelRef.current(),
    atWork: (butPen) => Boolean(handAtWork(butPen) || exportingCanvasRef.current || restoringCanvasRef.current),
    flush: async () => {
      if (!await mayWriteInk()) return
      // A pen still on the sheet while the note switches or the app closes:
      // commit that stroke first so the written page contains it.
      if (activePointerRef.current !== null || activeStrokeRef.current) forceEndActivePointerRef.current('blur')
      // A dot in its double-tap window is part of the page the caller wants written.
      commitPendingSolverTap()
      // A stroke buffered while the page restores is not on the page yet: wait for its replay (bounded), so the
      // write below carries it. A restore that never ends fails the flush instead of reporting a save.
      const waits = () => pendingInkPointerRef.current.length > 0 || drawnBeforePage()
      for (let waited = 0; waits() && waited < (inkPendingRef.current ? INK_FLUSH_PAGE_WAIT_MS : INK_FLUSH_RESTORE_WAIT_MS); waited += 50) {
        await new Promise((resolve) => window.setTimeout(resolve, 50))
      }
      if (waits()) throw new Error('Die Handschrift wird noch geladen – bitte kurz warten und erneut speichern.')
      await waitForCanvasExport()
      await saveQueueRef.current.catch(() => {})
      await saveTextFirst()
      // Strokes drawn while a write is in flight bump the revision; only a
      // write that saw the latest revision may clear the dirty flag.
      for (let attempt = 0; attempt < INK_FLUSH_MAX_ROUNDS; attempt += 1) {
        // A note switch or the app closing while the stored page failed to load
        // finds nothing to keep (a stroke buffered during the restore was
        // replayed above): the only change is the extent the layout grew.
        if (inkLoadBlocksSave()) return
        if (!dirtyRef.current || !inkPagePersists(strokesRef.current.length, inkRecordExists())) return
        await waitForCanvasExport()
        if (!await mayWriteInk()) return
        const savedRevision = revisionRef.current
        const textAfter = textAfterRef.current
        const titlesAfter = titlesAfterRef.current
        await writeInkPage(drawingPayload())
        takeTextOut(textAfter)
        takeTitlesOut(titlesAfter)
        if (revisionRef.current === savedRevision) {
          setDirty(false)
          return
        }
      }
      throw new Error('Die Handschrift ändert sich noch – bitte kurz warten und erneut speichern.')
    },
    unsavedInk: (closing = false) => {
      if (!inkPendingRef.current) return closing && !inkLoadBlocksSave() && inkPagePersists(strokesRef.current.length, inkRecordExists()) ? drawingPayload() : null
      // Strokes that still wait for the page go on the board now: from there they can be kept.
      if (pendingInkPointerRef.current.length) {
        inkReadyRef.current = true
        flushPendingInkRef.current()
      }
      return drawnBeforePage() ? drawingPayload() : null
    },
    refreshTraining: async () => {
      const loaded = await loadRecognitionResources()
      resourcesRef.current = loaded
      if (mountedRef.current) setResources(loaded)
    },
    supportSnapshot: () => ({ tool, inkMode }),
    applySupportTool: (next) => {
      if (next === 'eraser') {
        restoreUnmovedSelection()
        setTool('eraser')
        setArtPanelOpen(false)
        setGraphPanelOpen(false)
        setSelectionMode(false)
        setSelectionRect(null)
        return
      }
      if (next === 'select') {
        restoreUnmovedSelection()
        selectionLoopRef.current = null
        setSelectionLoop([])
        setTool('select')
        setArtPanelOpen(false)
        setGraphPanelOpen(false)
        setSelectionMode(true)
        setSelectionPurpose('edit')
        setSelectionRect(null)
        return
      }
      if (next === 'laser') {
        setTool('laser')
        setArtPanelOpen(false)
        setFigureLibraryOpen(false)
        setGraphPanelOpen(false)
        setSelectionMode(false)
        return
      }
      if (next === 'drawing') {
        setInkMode('drawing')
        setTool('pen')
        setGraphPanelOpen(false)
        return
      }
      if (next === 'writing') {
        setInkMode('writing')
        setTool('pen')
        setArtPanelOpen(false)
        setGraphPanelOpen(false)
        return
      }
      setTool('pen')
      setGraphPanelOpen(false)
    },
    exportOpenCanvas,
    exportInkDocument,
    exportPdfNoteMarks,
    finishCanvasExport,
    liveStrokes,
    replaceLiveInk: (ink, seen) => {
      const live = liveInkRef.current
      if (!live || !liveStrokes()) return 'busy'
      const folded = (list: unknown) => Array.isArray(list) && list.some((section) => (section as { collapsed?: unknown } | null)?.collapsed === true)
      if (folded(sectionsRef.current) || folded(ink.sections)) return 'sections'
      const [from, to] = [pageFrameOf(ink), livePageFrameRef.current()]
      const old = safeInkStrokes(ink.strokes, initialColorRef.current)
      if (!from || !to || from.pdf || to.pdf || !Array.isArray(ink.strokes) || old.length !== ink.strokes.length) return 'unreadable'
      const now = strokesRef.current
      const { pairs } = pairStrokes(old, from, old.map((stroke) => signature(stroke, true)), now, to, now.map((stroke) => signature(stroke, true)))
      const used = new Set(pairs)
      clearRecognitionScope()
      closeMathSolverSelection()
      closeMathCorrectionSession()
      pushInkUndoStep(undoRef.current, snapshotStrokes(now))
      endInkRedo()
      // A stroke that is on both pages stays the same one, so nothing is sent for it.
      strokesRef.current = [
        ...old.map((stroke, index) => (pairs[index] >= 0 ? now[pairs[index]] : placeStroke(stroke, from, to))),
        ...now.filter((stroke, index) => !used.has(index) && !seen.has(live.idOf(stroke) ?? '')),
      ]
      selectedStrokeIndexesRef.current = []
      selectionOriginRef.current = null
      selectionMovedRef.current = false
      setSelectionRect(null)
      setTokens([])
      setCorrection('')
      setAutomaticResult(null)
      // The old page can have reached further than this one.
      fitLivePageRef.current()
      bumpInkRevision()
      setDirty(true)
      updateHistoryState()
      return 'done'
    },
    historyDepth: () => (inkHydratingRef.current || inkLoadPendingRef.current ? null : { undo: undoRef.current.length, redo: redoRef.current.length }),
    stepConversion: (direction) => {
      if (inkHydratingRef.current || inkLoadPendingRef.current) return false
      const entry = (direction === 'undo' ? undoRef.current : redoRef.current).at(-1)
      const step = entry && conversionStepsRef.current.get(entry)
      if (!step || !(direction === 'redo' && textAfterRef.current.includes(step)) && !step.text.isNext(direction)) return false
      if (direction === 'undo') undoNowRef.current()
      else redoNowRef.current()
      return true
    },
    storedPageHeight: () => {
      const height = resolvePaperElement()?.offsetHeight ?? 0
      if (inkHydratingRef.current || inkLoadPendingRef.current || !height) return null
      return height * frameScaleRef.current.y / (baseScaleRef.current.y || 1)
    },
    inkBottom: () => bottomOfStrokes(strokesRef.current, sourceHeightRef.current) / SOURCE_WIDTH,
    // An insertion holds the board until its text is saved and its ink is off the page; an undo or redo of one, until ink and text are in place.
    inUse: () => Boolean(heldRef.current || insertingRef.current > 0 || textFirstRef.current || textAfterRef.current.length || activePointerRef.current !== null || activeStrokeRef.current || inkDragRef.current || pendingSolverTapRef.current
      || pendingInkPointerRef.current.length || exportingCanvasRef.current || restoringCanvasRef.current),
  }), [bumpInkRevision, clearRecognitionScope, closeMathCorrectionSession, closeMathSolverSelection, commitPendingSolverTap, drawingPayload, endInkRedo, liveStrokes, updateHistoryState, exportInkDocument, exportOpenCanvas, exportPdfNoteMarks, finishCanvasExport, handAtWork, inkFrame, inkLoadBlocksSave, inkMode, inkRecordExists, keepStepInk, mayWriteInk, resolvePaperElement, restoreUnmovedSelection, saveTextFirst, setDirty, takeTextOut, takeTitlesOut, tool, waitForCanvasExport, writeInkPage])

  // A move or resize of the selection that was queued for the next frame must not run after the board closed: it
  // would change the strokes of a gone board and mark its note dirty again.
  useEffect(() => () => {
    if (inkMoveFrameRef.current !== null) cancelAnimationFrame(inkMoveFrameRef.current)
    inkMoveFrameRef.current = null
  }, [])

  // The board closes (note switch, app close) while a dot still waits out its double-tap window (a full stop, an
  // i-dot): the dot belongs to the page, so it joins the strokes before the unmount save below writes them. This
  // effect has no dependencies, so it only runs at unmount, and it is declared before that save.
  useEffect(() => () => {
    const tap = pendingSolverTapRef.current
    if (!tap) return
    window.clearTimeout(tap.timer)
    pendingSolverTapRef.current = null
    pushInkUndoStep(undoRef.current, tap.snapshot)
    endInkRedo()
    strokesRef.current.push(tap.stroke)
    carryStroke(tap.stroke)
    pageEditedRef.current = true
    dirtyRef.current = true
  }, [carryStroke])

  useEffect(() => () => {
    if (saveRetryTimerRef.current !== null) window.clearTimeout(saveRetryTimerRef.current)
    if (handedOverRef.current) {
      // The pen can be on the sheet while a PDF note is opened again: what it wrote so far comes along.
      const live = activeStrokeRef.current
      if (live && live.points.length > 1 && !strokesRef.current.includes(live)) carryStroke(live)
      if (heldRef.current?.carried.length) handedOverRef.current(heldRef.current.carried)
      return
    }
    // Drawn before the page was read: no save may write that (`saveDrawing`).
    if (drawnBeforePage()) onUnsavedInkRef.current?.(drawingPayloadRef.current(), 'unread')
    else if (dirtyRef.current && inkPagePersists(strokesRef.current.length, inkRecordExists())) void saveLatestRef.current()
  }, [carryStroke, drawnBeforePage, inkRecordExists])

  // A lost GPU context wipes both bitmaps; the strokes are still in the model,
  // so repaint them the moment the browser hands the context back.
  useEffect(() => {
    const canvases = [canvasRef.current, committedCanvasRef.current].filter((canvas): canvas is HTMLCanvasElement => Boolean(canvas))
    if (!canvases.length) return
    const restore = () => {
      committedCanvasDirtyRef.current = true
      viewportPaintedRef.current = null
      scheduleRedraw()
    }
    for (const canvas of canvases) canvas.addEventListener('contextrestored', restore)
    return () => {
      for (const canvas of canvases) canvas.removeEventListener('contextrestored', restore)
    }
  }, [scheduleRedraw])

  const recognize = useCallback(async (
    requestedMode: RecognitionPreference = mode,
    scopedStrokes?: InkStroke[],
    include?: InkInclude,
  ) => {
    if (!settings.experimentalHandwritingToText) {
      setNotice({ kind: 'info', text: 'Handschrift zu Text ist experimentell und in den Einstellungen ausgeschaltet.' })
      return
    }
    const readInk = snapshotStrokes(handwritingStrokes(scopedStrokes ?? strokesRef.current))
    const engineStrokes: Stroke[] = readInk
    if (!engineStrokes.length) return
    const readPage = snapshotStrokes(strokesRef.current)
    const wholePage = !recognitionStrokesRef.current && engineStrokes.length === handwritingStrokes(strokesRef.current).length
    let inkWithinLimit = true
    const runId = ++recognitionRunRef.current
    setIsRecognizing(true)
    setRecognitionProgress(null)
    setNotice(null)
    setWholeFormulaResult(false)
    try {
      // The glyph recognizer and its model load on first need only: a text conversion that the line model reads never
      // pays for them (parsing that module is a long task of its own).
      let loaded: Awaited<ReturnType<typeof loadRecognitionResources>> | null = null
      let recognitionEngine: RecognitionModule | null = null
      const ensureClassic = async () => {
        if (loaded && recognitionEngine) return true
        const [nextLoaded, nextEngine] = await Promise.all([
          loadRecognitionResources(),
          loadRecognitionModule(),
        ])
        if (runId !== recognitionRunRef.current) throw new RecognitionCancelled()
        if (!nextLoaded.model.length) {
          setConversionOpen(true)
          setNotice({ kind: 'error', text: 'Das lokale Standardmodell konnte nicht geladen werden.' })
          return false
        }
        loaded = nextLoaded
        recognitionEngine = nextEngine
        resourcesRef.current = nextLoaded
        setResources(nextLoaded)
        return true
      }
      let enhancedMathUsed = false
      // A conversion works in slices: pen input, scrolling and typing get the event loop between them, and Cancel (or leaving
      // the note) stops it at the next gate.
      const runCancelled = () => runId !== recognitionRunRef.current || !mountedRef.current
      const gate = createRecognitionGate({ isCancelled: runCancelled })
      const reportProgress = (done: number, total: number) => {
        const now = performance.now()
        if (done < total && now - recognitionProgressAtRef.current < 200) return
        recognitionProgressAtRef.current = now
        setRecognitionProgress({ done, total })
      }
      const qwenVisionPlanned = Boolean(settings.qwenVisionRecognition && settings.qwenVisionLicenseAccepted && window.fanotes.recognizeQwenVision)
      // The line model reads first. In text mode its reading wins whenever it has text, in automatic mode when it is clearly
      // prose, so the glyph recognizer (the part whose cost grows faster than the page) only runs for the rest.
      const inkFirst = requestedMode !== 'math' && !qwenVisionPlanned && typeof window.fanotes.recognizeInkLine === 'function'
      let resolvedMode: RecognitionMode = requestedMode === 'math' ? 'math' : 'text'
      let recognized: RecognitionToken[] = []
      let value = ''
      let automaticDetection = null as AutomaticRecognitionResult | null
      let proseDetection = null as Pick<AutomaticRecognitionResult, 'confidence' | 'reason' | 'textScore' | 'mathScore'> | null
      const runClassic = async () => {
        if (!await ensureClassic()) return false
        const { recognizeClassicPage } = await import('../lib/pageRecognition')
        const classic = await recognizeClassicPage(
          recognitionEngine!,
          loaded!,
          engineStrokes,
          sourceHeight,
          requestedMode,
          recognitionLanguage,
          settings.lastRecognitionMode,
          gate,
          reportProgress,
        )
        resolvedMode = classic.mode
        recognized = classic.tokens
        value = classic.value
        automaticDetection = classic.automatic
        return true
      }
      if (!inkFirst && !await runClassic()) return

      // Optional Qwen3-VL (Intel NPU): recommended text engine. Run it before
      // the slower neural line model so the conversion uses the VLM first.
      let qwenVisionUsed = false
      const recognizeQwenVision = window.fanotes.recognizeQwenVision
      const qwenVisionReady = Boolean(
        settings.qwenVisionRecognition
        && settings.qwenVisionLicenseAccepted
        && recognizeQwenVision,
      )
      const textModeLikely = resolvedMode === 'text'
        || (
          requestedMode !== 'math'
          && Boolean(automaticDetection)
          && automaticDetection!.textScore > automaticDetection!.mathScore
        )
      if (textModeLikely && qwenVisionReady) {
        try {
          const {
            applyGlyphenWerkLegend,
            cleanQwenVisionText,
            renderQwenVisionImage,
            shouldPreferQwenVisionText,
          } = await import('../lib/qwenVisionRecognition')
          const visionImage = renderQwenVisionImage(engineStrokes, sourceWidth, sourceHeight)
          if (visionImage) {
            const visionPage = await applyGlyphenWerkLegend(
              visionImage,
              (resourcesRef.current ?? loaded!).samples,
            )
            const vision = await recognizeQwenVision!({
              pixels: visionPage.pixels,
              width: visionPage.width,
              height: visionPage.height,
              lineCount: visionPage.lineCount,
              language: recognitionLanguage === 'en' ? 'en' : 'de',
              hasGlyphLegend: Boolean(visionPage.hasGlyphLegend),
              maxNewTokens: Math.min(512, Math.max(128, visionPage.lineCount * 48 + engineStrokes.length * 6 + 96)),
            })
            if (runId !== recognitionRunRef.current) return
            const visionText = cleanQwenVisionText(vision.text || '')
            if (
              vision.device === 'NPU'
              && visionText
              && shouldPreferQwenVisionText(value, visionText, engineStrokes.length)
            ) {
              value = visionText
              qwenVisionUsed = true
              resolvedMode = 'text'
              recognized = []
              if (automaticDetection) {
                automaticDetection = {
                  ...automaticDetection,
                  mode: 'text',
                  value,
                  confidence: Math.max(automaticDetection.confidence, vision.confidence ?? 86),
                  reason: 'Qwen3-VL, empfohlene Texterkennung auf der Intel-NPU',
                  textScore: Math.max(automaticDetection.textScore, 1.55 + (vision.confidence ?? 86) / 45),
                }
              }
            }
          }
        } catch {
          // Optional vision engine failed; the classic text result stays.
        }
      }

      // Reading left-out ink too adds to a conversion the user may have corrected already.
      const shown = include ? inkConversionRef.current : null
      // Stored only together with the text on the card: a run that fails or is cancelled leaves both as they were.
      let read = shown
      if (requestedMode !== 'math' && !qwenVisionUsed) {
        let ink: InkRecognitionResult | null = null
        try {
          const [{ inkReadsWhole, recognizeInk }, { activateInkPersonalization }] = await Promise.all([
            import('../lib/inkRecognition'),
            import('../lib/inkPersonalization'),
          ])
          inkWithinLimit = inkReadsWhole(engineStrokes)
          await activateInkPersonalization(recognitionLanguage).catch(() => null)
          ink = await recognizeInk(
            engineStrokes,
            recognitionLanguage,
            sourceWidth,
            sourceHeight,
            {
              debug: inkRecognitionDebugEnabled(),
              cooperative: true,
              isCancelled: runCancelled,
              onProgress: reportProgress,
              include,
              // Leave cores for the pen, the painting and the rest of the machine.
              threads: Math.max(1, Math.floor((navigator.hardwareConcurrency || 4) / 4)),
            },
          )
        } catch (error) {
          if (error instanceof RecognitionCancelled) throw error
          // The classic glyph result stays; the diagnostics panel shows why.
          console.warn('Die Stifterkennung ist fehlgeschlagen.', error)
        }
        if (runId !== recognitionRunRef.current) return
        // Worked steps are text, unless the user has the formula model, which reads them as formulas.
        const steps = Boolean(ink && requestedMode === 'auto' && !(settings.enhancedMathRecognition && settings.enhancedMathLicenseAccepted) && readsAsSteps(ink))
        // Automatic mode and not clearly prose: the glyph recognizer reads too, and both readings are compared below.
        if (inkFirst && requestedMode === 'auto' && !steps && !(ink && readsAsProse(ink.text, ink)) && !await runClassic()) return
        if (ink) {
          logInkRecognitionDiagnostics(ink)
          const compact = ink.text.replace(/\s/gu, '')
          const inkModeAssessment = assessNeuralTextModeCandidate(
            ink.text,
            recognitionLanguage,
            ink,
            automaticDetection,
          )
          const letters = inkModeAssessment.letters
          const usableExplicitText = requestedMode === 'text' && (compact.length >= 1 || letters >= 1)
          if (ink.text && (steps || usableExplicitText || automaticDetection?.mode === 'text' || inkModeAssessment.shouldUseText)) {
            recognized = inkRecognitionTokens(ink)
            resolvedMode = 'text'
            value = ink.text
            read = { result: ink, strokes: engineStrokes }
            if (requestedMode === 'auto') {
              const inkTextScore = 1.1 + ink.confidence / 45 + Math.min(1.4, letters * 0.08)
              proseDetection = {
                confidence: ink.confidence,
                reason: ink.personalized
                  ? 'lokale Stifterkennung mit persönlicher Anpassung'
                  : 'lokale Stifterkennung (Zeilenmodell mit Sprachmodell)',
                textScore: Math.max(automaticDetection?.textScore ?? 0, inkTextScore),
                mathScore: automaticDetection?.mathScore ?? 0,
              }
            }
          }
        }
      }
      // The line model gave nothing for a text conversion: the glyph recognizer reads the page after all.
      if (inkFirst && requestedMode === 'text' && !read && !await runClassic()) return

      if (
        resolvedMode === 'math'
        && settings.enhancedMathRecognition
        && settings.enhancedMathLicenseAccepted
        && window.fanotes.recognizeEnhancedMath
      ) {
        try {
          const { renderEnhancedMathImage } = await import('../lib/enhancedMathRecognition')
          const image = renderEnhancedMathImage(engineStrokes, sourceWidth, sourceHeight)
          if (image) {
            const enhanced = await window.fanotes.recognizeEnhancedMath(image)
            // The independent MathWriting holdout shows a clear gain for
            // fractions, roots, limits, integrals and scripts. Simple linear
            // expressions remain on the existing recognizer: replacing those
            // merely because the optional decoder returned valid LaTeX caused
            // measurable regressions on out-of-domain handwriting.
            if (enhanced.recommended) {
              value = enhanced.latex
              enhancedMathUsed = true
              if (automaticDetection) automaticDetection = {
                ...automaticDetection,
                mode: 'math',
                value,
                reason: 'zweidimensionales lokales Formelmodell',
              }
            }
          }
        } catch {
          // Optional formula model failed; the classic math result stays.
        }
        if (runId !== recognitionRunRef.current) return
      }

      if (include) {
        if (!shown || !read || read === shown) { setNotice({ kind: 'error', text: 'Das Ausgelassene konnte nicht gelesen werden.' }); return }
        const { mergeReading } = await import('../lib/readingMerge')
        // A pen stroke meanwhile emptied the card: this reading belongs to the page before it.
        if (runId !== recognitionRunRef.current) return
        if (!correctionRef.current.trim()) { setNotice({ kind: 'info', text: 'Die Seite oder der Text hat sich geändert. Konvertiere noch einmal.' }); return }
        const merged = mergeReading(shown.result.text, read.result.text, correctionRef.current)
        if (merged === null) {
          setNotice({ kind: 'info', text: 'Dein korrigierter Text bleibt, wie er ist: Er liess sich mit dem neu Gelesenen nicht zusammenführen.' })
          return
        }
        value = merged
      }
      inkConversionRef.current = read
      const leftOut = read?.result.leftOut
      // A drawing between the words is not in the text, so it is not part of what the text replaces.
      const drawn = new Set(leftOut?.drawing.map((index) => readInk[index]))
      const inText = new Set(readInk.filter((stroke) => !drawn.has(stroke)))
      convertedInkRef.current = { page: readPage, read: new Set(readPage.flatMap((stroke, index) => (inText.has(stroke) ? [index] : []))), whole: inkWithinLimit }
      pageConversionRef.current = wholePage && resolvedMode === 'text' && value.trim()
        ? { text: read?.result.text ?? value, whole: !leftOut?.words.length && !leftOut?.drawing.length && inkWithinLimit }
        : null
      if (!include) setAiAsked(false) // Left-out ink is added to the text of the card, which may hold an answer.
      const detection = proseDetection ?? automaticDetection
      setAutomaticResult(detection ? {
        confidence: detection.confidence,
        reason: detection.reason,
        textScore: detection.textScore,
        mathScore: detection.mathScore,
      } : null)
      onSettingsChange?.({
        recognitionMode: requestedMode,
        lastRecognitionMode: resolvedMode,
      })
      setRecognizedMode(resolvedMode)
      // Whole-formula decoding has no trustworthy one-to-one mapping to the
      // classic glyph tokens. Hiding those stale alternatives also prevents a
      // later insertion from training the personal glyph model on a mismatched
      // sequence.
      setTokens(enhancedMathUsed || qwenVisionUsed ? [] : recognized)
      setWholeFormulaResult(enhancedMathUsed)
      setConversionLeftOut((current) => ({
        words: include?.words ? current.words : read?.result.leftOut.words.length ?? 0,
        drawing: include?.drawing ? current.drawing : Boolean(read?.result.leftOut.drawing.length),
        include: include ?? {},
      }))
      setCorrection(value)
      setConversionOpen(true)
    } catch (error) {
      if (runId === recognitionRunRef.current) {
        setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Handschrift konnte nicht analysiert werden.' })
      }
    } finally {
      if (mountedRef.current && runId === recognitionRunRef.current) { setIsRecognizing(false); setRecognitionProgress(null) }
    }
  }, [mode, onSettingsChange, settings.enhancedMathLicenseAccepted, settings.enhancedMathRecognition, settings.experimentalHandwritingToText, settings.lastRecognitionMode, settings.qwenVisionLicenseAccepted, settings.qwenVisionRecognition, recognitionLanguage, sourceHeight, sourceWidth])

  useEffect(() => {
    recognizeLatestRef.current = recognize
  }, [recognize])

  const cancelRecognition = useCallback(() => {
    endRecognition()
    setNotice({ kind: 'info', text: 'Konvertierung abgebrochen.' })
  }, [endRecognition])

  // Closing the board (note switch, app close) ends a running conversion: its result belongs to this note only.
  useEffect(() => () => { recognitionRunRef.current += 1 }, [])

  const recognizePage = useCallback(() => {
    if (!settings.experimentalHandwritingToText) {
      setNotice({ kind: 'info', text: 'Handschrift zu Text ist experimentell und in den Einstellungen ausgeschaltet.' })
      return
    }
    closeMathSolverSelection()
    closeMathCorrectionSession()
    setMathCorrectorEnabled(false)
    recognitionStrokesRef.current = null
    setRecognitionScope('page')
    setSelectionMode(false)
    setSelectionRect(null)
    setConversionOpen(true)
    void recognize(mode, handwritingStrokes(strokesRef.current))
  }, [closeMathCorrectionSession, closeMathSolverSelection, mode, recognize, settings.experimentalHandwritingToText])

  /**
   * Shows transformed ink. `settled` marks a finished step (a key press, a drag's end): that bumps the ink
   * revision, which starts the autosave and refreshes the export cache. Frames of a drag skip it.
   */
  const commitTransformedInk = useCallback((next: InkStroke[], settled = false) => {
    selectedStrokeIndexesRef.follow(strokesRef.current, next)
    strokesRef.current = next
    pageEditedRef.current = true
    committedCanvasDirtyRef.current = true
    scheduleRedraw()
    setDirty(true)
    updateHistoryState()
    if (settled) bumpInkRevision()
  }, [bumpInkRevision, scheduleRedraw, setDirty, updateHistoryState])

  const inkMovePendingRef = useRef({ dx: 0, dy: 0 })
  const inkMoveFrameRef = useRef<number | null>(null)
  const inkProxyFrameRef = useRef(0)

  /** Selections below this many points are cheap to repaint every frame; heavier ones move as a cached bitmap. */
  const INK_DRAG_PROXY_POINTS = 1500

  /** Page height in page-width units: a turn converts y with it, so the ink turns as it looks on paper. */
  const inkPageAspect = () => sourceHeightRef.current / Math.max(1, sourceWidthRef.current)

  /** The pivot of a turn: the middle of the selection's drawing (a figure stamp's drawn box included, as the box shows). */
  const inkTurnPivot = useCallback((indexes: readonly number[]) => {
    const box = boundsOfInkIndexes(strokesRef.current, indexes, inkExtentOf)
    return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null
  }, [inkExtentOf])

  /** The run of turns the selection is in (a new one when the ink changed since the last turn). */
  const inkTurnSessionFor = useCallback((indexes: readonly number[]): InkTurnSession | null => {
    const current = turnSessionRef.current
    if (current && current.strokes === strokesRef.current && current.indexes.length === indexes.length && current.indexes.every((value, at) => value === indexes[at])) return current
    const pivot = inkTurnPivot(indexes)
    if (!pivot) return null
    const fresh: InkTurnSession = { strokes: strokesRef.current, base: strokesRef.current.slice(), indexes: indexes.slice(), pivotX: pivot.x, pivotY: pivot.y, shiftX: 0, shiftY: 0, total: 0 }
    turnSessionRef.current = fresh
    return fresh
  }, [inkTurnPivot])

  /**
   * Shows a turn on the selection box while the handle is dragged: the box turns with the ink, the angle reads upright
   * in its middle (filled when a detent holds it) and the dial of marks stays in the page's frame.
   * Null puts the box back (the caller then fits it around the turned ink).
   */
  const showInkTurn = useCallback((box: HTMLElement | null, turn: InkSelectRotation | null, origin: SelectionRect | null, info?: { angle: number; detent: TurnDetent; held: number | null } | null) => {
    if (!box) return
    const angle = box.querySelector<HTMLElement>('.lw-selection-angle')
    const dial = box.querySelector<HTMLElement>('.lw-selection-dial')
    if (!turn || !origin) {
      box.style.transform = ''
      box.style.transformOrigin = ''
      delete box.dataset.turning
      delete box.dataset.detent
      if (angle) { angle.textContent = ''; angle.style.transform = '' }
      if (dial) { dial.style.transform = ''; dial.querySelector('.is-on')?.classList.remove('is-on') }
      return
    }
    const overlay = pageOverlayRef.current
    const width = overlay?.clientWidth ?? 0
    const height = overlay?.clientHeight ?? 0
    box.style.transformOrigin = `${(turn.centerX - origin.x) / Math.max(1e-6, origin.width) * 100}% ${(turn.centerY - origin.y) / Math.max(1e-6, origin.height) * 100}%`
    box.style.transform = `translate(${turn.dx * width}px, ${turn.dy * height}px) rotate(${turn.degrees}deg)`
    box.dataset.turning = ''
    if (info?.detent) box.dataset.detent = info.detent
    else delete box.dataset.detent
    if (angle) {
      angle.textContent = `${shownTurnAngle(info?.angle ?? turn.degrees)}°`
      angle.style.transform = `translate(-50%, -50%) rotate(${-turn.degrees}deg)`
    }
    if (dial) {
      dial.style.transform = `rotate(${-turn.degrees}deg)`
      const held = info?.held ?? null
      const on = held === null ? null : dial.querySelector<HTMLElement>(`[data-mark="${((Math.round(held / 15) % 24) + 24) % 24}"]`)
      const was = dial.querySelector('.is-on')
      if (was !== on) { was?.classList.remove('is-on'); on?.classList.add('is-on') }
    }
  }, [])

  // The "Einrasten beim Drehen" zone, read on every pointer move so a changed setting applies to the next drag at once.
  const turnSnapRef = useRef(normalizeTurnSnap(settings.turnSnapDegrees))
  turnSnapRef.current = normalizeTurnSnap(settings.turnSnapDegrees)

  /**
   * The turn for the pointer at (x, y) of a rotate drag. The pointer's angle is followed without wrapping and mapped to a
   * whole-degree angle from the selection's original orientation (detents within the "Einrasten beim Drehen" zone;
   * Shift: 15 degree steps; Alt: free). Keeps the last turn that fits the page.
   */
  const inkTurnAt = (drag: NonNullable<typeof inkDragRef.current>, x: number, y: number, keys: { shift: boolean; alt: boolean }) => {
    const session = drag.session
    if (!session) return
    const aspect = inkPageAspect()
    const pointer = inkAngleAt(x, y, drag.pivotX, drag.pivotY, aspect)
    drag.rawAngle = followPointerAngle(drag.rawAngle, drag.pointerAngle, pointer)
    drag.pointerAngle = pointer
    const pick = pickTurnAngle(drag.rawAngle, drag.held, keys.alt ? 'free' : keys.shift ? 'steps' : 'detents', turnSnapRef.current)
    drag.held = pick.held
    const commit = planInkRotation(drag.base, selectedStrokeIndexesRef.current, session.pivotX, session.pivotY, pick.angle, aspect)
    if (!commit) return
    drag.commitTurn = commit
    drag.angle = pick.angle
    drag.detent = pick.detent
    drag.turn = { centerX: drag.pivotX, centerY: drag.pivotY, degrees: pick.angle - session.total, dx: commit.dx - session.shiftX, dy: commit.dy - session.shiftY }
  }

  /** Puts the cached bitmap and the selection box where the pointer is (only once the page below is repainted). */
  const applyInkDragProxy = useCallback((drag: NonNullable<typeof inkDragRef.current>) => {
    const proxy = dragProxyRef.current
    if (!proxy) return
    let rect: SelectionRect = drag.origin
    if (drag.kind === 'rotate') {
      if (drag.turn) proxy.rotate(drag.turn.centerX, drag.turn.centerY, drag.turn.degrees, drag.turn.dx, drag.turn.dy)
      showInkTurn(drag.box, drag.turn, drag.origin, { angle: drag.angle, detent: drag.detent, held: drag.held })
      return
    }
    if (drag.kind === 'move') {
      const shift = clampProxyShift(proxy.bounds, drag.shift.dx, drag.shift.dy)
      proxy.translate(shift.dx, shift.dy)
      rect = { ...drag.origin, x: drag.origin.x + shift.dx, y: drag.origin.y + shift.dy }
    } else if (drag.applied) {
      proxy.scale(drag.applied.anchorX, drag.applied.anchorY, drag.applied.scaleX, drag.applied.scaleY, drag.applied.even)
      rect = padInkRect(drag.applied.rect)
      showInkSize(drag.box, drag.applied)
    }
    const style = drag.box?.style
    if (style) {
      style.left = `${rect.x * 100}%`
      style.top = `${rect.y * 100}%`
      style.width = `${rect.width * 100}%`
      style.height = `${rect.height * 100}%`
    }
  }, [showInkTurn])

  /**
   * One animation frame of a bitmap drag: paint the selected strokes into the cache (in short slices), repaint
   * the page without them once, then only move the cache. The page repaint of a heavy page runs as its usual
   * sliced job, so no task of the drag grows with the number of strokes.
   */
  const stepInkDragProxy = useCallback(() => {
    inkProxyFrameRef.current = 0
    const drag = inkDragRef.current
    const proxy = dragProxyRef.current
    if (!drag || !proxy || drag.mode !== 'proxy') return
    if (drag.phase === 'painting') {
      if (!proxy.step()) { inkProxyFrameRef.current = requestAnimationFrame(stepInkDragProxy); return }
      const hidden = new Set(selectedStrokeIndexesRef.current)
      dragHideRef.current = { rest: strokesRef.current.filter((_, index) => !hidden.has(index)) }
      proxy.show()
      committedCanvasDirtyRef.current = true
      redraw()
      drag.phase = 'hiding'
      inkProxyFrameRef.current = requestAnimationFrame(stepInkDragProxy)
      return
    }
    if (drag.phase === 'hiding') {
      drag.waited += 1
      if ((committedCanvasDirtyRef.current || inkPaintJobRef.current || drawFrameRef.current !== null) && drag.waited < 120) {
        inkProxyFrameRef.current = requestAnimationFrame(stepInkDragProxy)
        return
      }
      drag.phase = 'ready'
    }
    applyInkDragProxy(drag)
  }, [applyInkDragProxy, redraw])

  const scheduleInkDragProxy = useCallback(() => {
    if (!inkProxyFrameRef.current) inkProxyFrameRef.current = requestAnimationFrame(stepInkDragProxy)
  }, [stepInkDragProxy])

  /** The first real movement of a heavy selection: builds the bitmap cache. False keeps the per-frame path. */
  const beginInkDragProxy = useCallback((drag: NonNullable<typeof inkDragRef.current>): boolean => {
    const indexes = selectedStrokeIndexesRef.current
    let points = 0
    for (const stroke of strokesRef.current) points += stroke.points.length
    const host = pageOverlayRef.current
    if (!host || points < INK_DRAG_PROXY_POINTS) return false
    dragProxyRef.current?.dispose()
    const smoothing = settings.smoothing
    const proxy = createInkDragProxy({
      host,
      strokes: strokesRef.current,
      indexes,
      scale: (window.devicePixelRatio || 1) * Math.max(0.5, viewZoomRef.current),
      draw: (context, stroke: InkStroke, pageWidth, pageHeight, layoutWidth, coverage) => {
        drawInkStroke(context, stroke, pageWidth, pageHeight, smoothing, 1, sourceWidthRef.current, layoutWidth, stroke.points.length, coverage ? { coverage, stamp: true } : undefined)
      },
      needsCoverage: (stroke: InkStroke) => inkStrokeNeedsMarkerCoverage(stroke),
      createCoverage: createMarkerCoverage,
      extentOf: (stroke: InkStroke) => inkExtentOf(stroke),
    })
    if (!proxy) return false
    dragProxyRef.current = proxy
    drag.phase = 'painting'
    drag.waited = 0
    inkMovePendingRef.current = { dx: 0, dy: 0 }
    scheduleInkDragProxy()
    return true
  }, [inkExtentOf, scheduleInkDragProxy, settings.smoothing])

  const flushInkMove = useCallback(() => {
    if (inkMoveFrameRef.current !== null) {
      cancelAnimationFrame(inkMoveFrameRef.current)
      inkMoveFrameRef.current = null
    }
    const { dx, dy } = inkMovePendingRef.current
    inkMovePendingRef.current = { dx: 0, dy: 0 }
    const drag = inkDragRef.current
    if (!drag || drag.mode === 'proxy') return
    if (drag.kind === 'rotate') {
      if (!drag.turn || !drag.commitTurn) return
      commitTransformedInk(rotateInkSelection(strokesRef.current, drag.base, selectedStrokeIndexesRef.current, drag.commitTurn, sourceHeightRef.current / Math.max(1, sourceWidthRef.current)))
      showInkTurn(drag.box, drag.turn, drag.origin, { angle: drag.angle, detent: drag.detent, held: drag.held })
      return
    }
    if (drag.kind === 'scale') {
      const next = drag.target
      if (!next) return
      drag.target = null
      commitTransformedInk(resizeInkSelection(strokesRef.current, drag.base, selectedStrokeIndexesRef.current, next))
      setSelectionRect(padInkRect(next.rect))
      showInkSize(drag.box, next)
      return
    }
    if (dx === 0 && dy === 0) return
    const shift = clampInkSelectionShift(strokesRef.current, selectedStrokeIndexesRef.current, dx, dy)
    commitTransformedInk(moveInkSelection(strokesRef.current, selectedStrokeIndexesRef.current, dx, dy))
    drag.origin = { ...drag.origin, x: drag.origin.x + shift.dx, y: drag.origin.y + shift.dy }
    setSelectionRect({ ...drag.origin, x: clamp(drag.origin.x), y: clamp(drag.origin.y, 0, 8) })
  }, [commitTransformedInk, showInkTurn])

  /** Keeps the bitmap of a finished drag up until the repainted page shows the ink, so nothing blinks. */
  const releaseInkDragProxy = useCallback((proxy: InkDragProxy) => {
    let frames = 0
    const wait = () => {
      frames += 1
      const painting = committedCanvasDirtyRef.current || inkPaintJobRef.current || drawFrameRef.current !== null
      if (painting && frames < 120) { requestAnimationFrame(wait); return }
      // One more frame lets the swapped bitmap reach the screen before the cache goes.
      requestAnimationFrame(() => {
        proxy.dispose()
        if (dragProxyRef.current === proxy) dragProxyRef.current = null
      })
    }
    requestAnimationFrame(wait)
  }, [])

  useEffect(() => () => {
    if (inkProxyFrameRef.current) cancelAnimationFrame(inkProxyFrameRef.current)
    dragHideRef.current = null
    dragProxyRef.current?.dispose()
    dragProxyRef.current = null
  }, [])

  /**
   * Drops a lasso drag without committing it, for when the selection goes away mid-drag (undo, redo, deselect):
   * no pointerup will reach the unmounted box. The undo step it pushed stays; nothing more is pushed.
   */
  const abortInkDrag = useCallback(() => {
    if (!inkDragRef.current && !dragProxyRef.current && inkMoveFrameRef.current === null) return
    if (inkMoveFrameRef.current !== null) { cancelAnimationFrame(inkMoveFrameRef.current); inkMoveFrameRef.current = null }
    if (inkProxyFrameRef.current) { cancelAnimationFrame(inkProxyFrameRef.current); inkProxyFrameRef.current = 0 }
    inkMovePendingRef.current = { dx: 0, dy: 0 }
    const hadProxy = dragProxyRef.current !== null || dragHideRef.current !== null
    const half = Boolean(inkDragRef.current?.committed)
    const aborted = inkDragRef.current?.box ?? null
    if (aborted) delete aborted.dataset.dragging
    showInkSize(aborted, null)
    showInkTurn(aborted, null, null)
    inkDragRef.current = null
    dragHideRef.current = null
    dragProxyRef.current?.dispose()
    dragProxyRef.current = null
    if (hadProxy) { committedCanvasDirtyRef.current = true; scheduleRedraw() }
    // What the frames of the drag changed stays, and is sent and saved now.
    if (half) bumpInkRevision()
  }, [bumpInkRevision, scheduleRedraw, showInkTurn])
  useEffect(() => {
    if (!selectionRect) abortInkDrag()
  }, [selectionRect, abortInkDrag])
  // The page changed under a selection and none of its strokes is left (erased by another person, another version): no box around nothing.
  useEffect(() => {
    if (selectionRect && selectionPurpose === 'edit' && !selectionMode && !selectedStrokeIndexesRef.current.length) setSelectionRect(null)
  }, [revision, selectionMode, selectionPurpose, selectionRect])

  /** After a turn drag: the run goes on from the array the turn left, so the next turn counts from the same original. */
  const keepInkTurnSession = useCallback((drag: NonNullable<typeof inkDragRef.current>) => {
    const session = drag.session
    if (!session || !drag.commitTurn) return
    turnSessionRef.current = { ...session, strokes: strokesRef.current, total: drag.angle, shiftX: drag.commitTurn.dx, shiftY: drag.commitTurn.dy }
  }, [])

  /** Ends a move or resize drag: the box shrinks back around the ink, so the next resize starts from the real edges. */
  const endInkDrag = useCallback((box: HTMLElement) => {
    const drag = inkDragRef.current
    const proxy = dragProxyRef.current
    if (drag?.mode === 'proxy' && proxy) {
      if (inkProxyFrameRef.current) { cancelAnimationFrame(inkProxyFrameRef.current); inkProxyFrameRef.current = 0 }
      proxy.freeze()
      inkDragRef.current = null
      box.style.cursor = ''
      delete box.dataset.dragging
      showInkSize(box, null)
      showInkTurn(box, null, null)
      const indexes = selectedStrokeIndexesRef.current
      dragHideRef.current = null
      // The one commit of the drag: the full transform on the real strokes.
      let rect: SelectionRect | null = null
      if (drag.kind === 'move') {
        const shift = clampProxyShift(proxy.bounds, drag.shift.dx, drag.shift.dy)
        commitTransformedInk(moveInkSelection(strokesRef.current, indexes, shift.dx, shift.dy), true)
        rect = { ...drag.origin, x: clamp(drag.origin.x + shift.dx), y: clamp(drag.origin.y + shift.dy, 0, 8) }
      } else if (drag.kind === 'rotate' && drag.turn && drag.commitTurn) {
        commitTransformedInk(rotateInkSelection(strokesRef.current, drag.base, indexes, drag.commitTurn, sourceHeightRef.current / Math.max(1, sourceWidthRef.current)), true)
        keepInkTurnSession(drag)
        rect = boundsOfInkIndexes(strokesRef.current, indexes, inkExtentOf)
      } else if (drag.kind === 'scale' && drag.applied) {
        commitTransformedInk(resizeInkSelection(strokesRef.current, drag.base, indexes, drag.applied), true)
        rect = boundsOfInkIndexes(strokesRef.current, indexes, inkExtentOf)
      } else {
        committedCanvasDirtyRef.current = true
        scheduleRedraw()
      }
      if (rect) setSelectionRect(rect)
      releaseInkDragProxy(proxy)
      fitPageToInk()
      return
    }
    flushInkMove()
    inkDragRef.current = null
    box.style.cursor = ''
    delete box.dataset.dragging
    showInkSize(box, null)
    showInkTurn(box, null, null)
    if (drag?.committed && drag.kind === 'rotate' && drag.commitTurn) keepInkTurnSession(drag)
    if (drag?.committed) {
      // The drag's frames only painted: save and re-index the finished ink once.
      bumpInkRevision()
      const bounds = drag.kind !== 'move' ? boundsOfInkIndexes(strokesRef.current, selectedStrokeIndexesRef.current, inkExtentOf) : null
      if (bounds) setSelectionRect(bounds)
    }
    fitPageToInk()
  }, [bumpInkRevision, commitTransformedInk, fitPageToInk, flushInkMove, inkExtentOf, keepInkTurnSession, releaseInkDragProxy, scheduleRedraw, showInkTurn])

  // All three (the lasso too) keep places of the page as it was at pen-down: the page grown in between, the ink was saved beside where the screen
  // showed it, and the eraser cut lines it never touched. A drag that lost its pointer, or one of over a minute, ends here.
  const gestureHeldSinceRef = useRef(0)
  gestureHoldsPageRef.current = () => {
    const drag = inkDragRef.current
    const dragging = Boolean(drag?.box?.isConnected && drag.box.hasPointerCapture(drag.pointerId))
    const erasing = activePointerRef.current !== null && gestureToolRef.current === 'eraser'
    const looping = activePointerRef.current !== null && selectionLoopRef.current !== null
    const now = performance.now()
    if (dragging || erasing || looping) {
      gestureHeldSinceRef.current ||= now
      if (now - gestureHeldSinceRef.current < GESTURE_HOLDS_PAGE_MS) return true
    }
    letGoOfPageRef.current()
    return false
  }
  letGoOfPageRef.current = () => {
    gestureHeldSinceRef.current = 0
    eraserAnchorRef.current = null
    const box = inkDragRef.current?.box
    if (box) endInkDrag(box)
  }

  const beginInkEdit = useCallback(() => {
    restoreUnmovedSelection()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    setMathCorrectorEnabled(false)
    closeConversion()
    setArtPanelOpen(false)
    setFigureLibraryOpen(false)
    setGraphPanelOpen(false)
    setTapTool(null)
    selectionLoopRef.current = null
    setSelectionLoop([])
    setTool('select')
    selectedStrokeIndexesRef.current = []
    setSelectionMode(true)
    setSelectionPurpose('edit')
    setSelectionRect(null)
  }, [closeConversion, closeMathCorrectionSession, closeMathSolverSelection, restoreUnmovedSelection])

  const aiAskOn = useSyncExternalStore(subscribeAiAskAvailable, aiAskAvailable, aiAskAvailable)
  /** "Mit AI beantworten": the selected strokes go to the AI provider as one picture. */
  const askAiAboutStrokes = useCallback((indexes: readonly number[], anchor: Element | null) => {
    const strokes = indexes.flatMap((index) => strokesRef.current[index] ? [strokesRef.current[index]] : [])
    const imageDataUrl = renderInkSelectionImage(strokes, sourceWidthRef.current, sourceHeightRef.current)
    if (!imageDataUrl) return
    const box = (anchor?.closest('.lw-selection-rect, .lw-lasso-selection') ?? anchor)?.getBoundingClientRect()
    askAiAboutInk({ imageDataUrl, rect: box ? { left: box.left, top: box.top, bottom: box.bottom } : { left: window.innerWidth / 2 - 180, top: 80, bottom: 80 } })
  }, [])

  /** One undo step for an edit of the selected ink: the page as the selection found it, then the redo stack is cleared. */
  const pushInkUndo = useCallback(() => {
    pushInkUndoStep(undoRef.current, selectionOriginRef.current && !selectionMovedRef.current
      ? selectionOriginRef.current
      : inkEditUndoSnapshot(strokesRef.current))
    endInkRedo()
  }, [])

  const copySelectedInk = useCallback(() => {
    const indexes = selectedStrokeIndexesRef.current
    if (!indexes.length) return
    pushInkUndo()
    selectionOriginRef.current = null
    selectionMovedRef.current = true
    const shift = clampInkSelectionShift(strokesRef.current, indexes, 0.03, 0.03)
    const copied = copyInkSelection(strokesRef.current, indexes, 0.03, 0.03)
    strokesRef.current = copied.strokes
    selectedStrokeIndexesRef.current = copied.indexes
    setSelectionRect((current) => current && { ...current, x: clamp(current.x + shift.dx), y: clamp(current.y + shift.dy, 0, 8) })
    committedCanvasDirtyRef.current = true
    scheduleRedraw()
    setDirty(true)
    updateHistoryState()
    bumpInkRevision()
  }, [bumpInkRevision, pushInkUndo, scheduleRedraw, setDirty, updateHistoryState])

  /** The selection minus strokes whose layer was locked or hidden after the lasso closed. */
  const actionableSelection = () => {
    if (heldRef.current || insertStep.running) return []
    const selected = selectedStrokeIndexesRef.current
    if (!selected.length || !constructionProtects()) return selected
    const allowed = selectableIndexes(strokesRef.current, selected, layersRef.current, draftingSettingsRef.current.showConstruction)
    if (allowed.length !== selected.length) selectedStrokeIndexesRef.current = allowed
    return allowed
  }

  const deleteSelectedInk = useCallback(() => {
    const indexes = new Set(actionableSelection())
    if (!indexes.size) return
    pushInkUndo()
    selectionOriginRef.current = null
    selectionMovedRef.current = true
    const before = strokesRef.current
    const next = before.filter((_, index) => !indexes.has(index))
    noteErasedInkRef.current(before, next)
    strokesRef.current = next
    noteStrokesErased(before.length - next.length)
    selectedStrokeIndexesRef.current = []
    setSelectionRect(null)
    committedCanvasDirtyRef.current = true
    scheduleRedraw()
    setDirty(true)
    updateHistoryState()
    bumpInkRevision()
    fitPageToInk()
    // The focused button vanishes with the selection; keep keyboard shortcuts alive.
    queueMicrotask(() => boardRef.current?.focus({ preventScroll: true }))
  }, [bumpInkRevision, fitPageToInk, pushInkUndo, scheduleRedraw, setDirty, updateHistoryState])

  // ── Ctrl+C, Ctrl+X and Ctrl+V on lassoed ink, also into another note ───────────────────────────
  const clipBlocked = (target: EventTarget | null) => !inputActive || exportingCanvasRef.current || restoringCanvasRef.current
    || (target instanceof Element && Boolean(target.closest('input, textarea, select, [contenteditable="true"], .lw-tth-dialog, .lw-tth-backdrop, .lw-graph-panel')))
  const clipPage = (): PageFrame => ({ w: sourceWidthRef.current, h: sourceHeightRef.current, ox: sourceOriginXRef.current, oy: sourceOriginYRef.current })

  const copyInkToClipboard = (event: React.ClipboardEvent, cut: boolean) => {
    if (clipBlocked(event.target) || !editSelectionRef.current) return
    const strokes = actionableSelection().map((index) => strokesRef.current[index])
    if (!strokes.length) return
    event.preventDefault()
    event.clipboardData.setData(INK_CLIP_TYPE, holdInkClip(strokes, clipPage()))
    if (cut) deleteSelectedInk()
  }

  const pasteInkFromClipboard = (event: React.ClipboardEvent) => {
    const id = event.clipboardData.getData(INK_CLIP_TYPE)
    if (!id || clipBlocked(event.target) || heldRef.current || insertStep.running || !inkReadyRef.current || activeStrokeRef.current || inkDragRef.current) return
    const strokes = inkClipOnPage<InkStroke>(id, clipPage(), visibleSheetCentre(), {
      board: boardRef.current as object,
      layerUsable: (layerId) => draftingSettingsRef.current.showConstruction && layersRef.current.some((layer) => layer.id === layerId && layer.visible && !layer.locked),
    })
    if (!strokes) return
    event.preventDefault()
    if (inkRefused(notePath)) return
    beginInkEdit()
    pushInkUndo()
    const start = strokesRef.current.length
    strokesRef.current = [...strokesRef.current, ...strokes]
    const placed = strokes.map((_, index) => start + index)
    selectedStrokeIndexesRef.current = placed
    selectionMovedRef.current = true
    setSelectionMode(false)
    setSelectionRect(boundsOfInkIndexes(strokesRef.current, placed, inkExtentOf))
    committedCanvasDirtyRef.current = true
    scheduleRedraw()
    setDirty(true)
    updateHistoryState()
    bumpInkRevision()
    fitPageToInk()
  }

  // ── Construction layers ────────────────────────────────────────────────────────────────────────
  /**
   * Takes a new layer list. A change of what this device shows (`view`) is stored on the device only; any other
   * change (names, colours, locks, order, the active layer, adding, deleting) is part of the note and is saved.
   */
  const commitLayers = useCallback((next: ConstructionLayer[], options: { active?: string; scope: 'view' | 'note' }) => {
    layersRef.current = next
    setConstructionLayersState(next)
    if (options.active !== undefined && options.active !== activeLayerRef.current) {
      activeLayerRef.current = options.active
      setActiveLayerIdState(options.active)
    }
    writeLayerView(drawingIdRef.current || layerNoteKeyRef.current, layerVisibility(next))
    if (options.scope === 'note') {
      setDirty(true)
      bumpInkRevision({ redrawCommitted: false, updateTranscript: false })
    }
  }, [bumpInkRevision, setDirty])

  const layerColorOf = useCallback((id: string) => (
    layersRef.current.find((layer) => layer.id === id)?.color ?? draftingSettingsRef.current.constructionColor
  ), [])

  const setLayerVisible = useCallback((id: string, visible: boolean) => {
    commitLayers(patchLayer(layersRef.current, id, { visible }), { scope: 'view' })
  }, [commitLayers])

  ensureLayerVisibleRef.current = () => {
    const active = layersRef.current.find((layer) => layer.id === activeLayerRef.current)
    if (active && !active.visible) setLayerVisible(active.id, true)
  }


  const addConstructionLayer = useCallback(() => {
    const word = translateUiText('Konstruktion')
    let number = layersRef.current.length + 1
    while (layersRef.current.some((layer) => layer.name === `${word} ${number}`)) number += 1
    const created = addLayer(layersRef.current, `${word} ${number}`)
    if (created) commitLayers(created.layers, { active: created.id, scope: 'note' })
  }, [commitLayers])

  const deleteConstructionLayer = useCallback((id: string, moveTo: string | null) => {
    const layers = layersRef.current
    if (layers.length < 2 || !layers.some((layer) => layer.id === id)) return
    const target = moveTo && moveTo !== id && layers.some((layer) => layer.id === moveTo) ? moveTo : null
    const before = strokesRef.current
    const next = dropLayerStrokes(before, layers, id, target ? { id: target, color: layerColorOf(target) } : null)
    const changed = next.length !== before.length || next.some((stroke, index) => stroke !== before[index])
    if (changed) {
      pushInkUndo()
      const step = undoRef.current.at(-1)
      if (step) layerStepsRef.current.set(step, { layers, active: activeLayerRef.current })
      selectionOriginRef.current = null
      selectionMovedRef.current = true
      noteErasedInkRef.current(before, next)
      strokesRef.current = next
      selectedStrokeIndexesRef.current = []
      setSelectionRect(null)
      committedCanvasDirtyRef.current = true
      scheduleRedraw()
      updateHistoryState()
    }
    const remaining = removeLayer(layers, id)
    commitLayers(remaining, {
      active: activeLayerRef.current === id ? (target ?? remaining[0].id) : activeLayerRef.current,
      scope: 'note',
    })
    if (changed) bumpInkRevision()
  }, [bumpInkRevision, commitLayers, layerColorOf, pushInkUndo, scheduleRedraw, updateHistoryState])

  /** Lasso action: puts the selected strokes on a layer (and makes them construction strokes). */
  const moveSelectedInkToLayer = useCallback((layerId: string) => {
    const indexes = selectedStrokeIndexesRef.current
    if (!indexes.length || !layersRef.current.some((layer) => layer.id === layerId)) return
    pushInkUndo()
    selectionOriginRef.current = null
    selectionMovedRef.current = true
    const assigned = assignStrokesToLayer(strokesRef.current, indexes, layerId, layerColorOf(layerId))
    selectedStrokeIndexesRef.follow(strokesRef.current, assigned)
    strokesRef.current = assigned
    if (layersRef.current.find((layer) => layer.id === layerId)?.visible === false) setLayerVisible(layerId, true)
    committedCanvasDirtyRef.current = true
    scheduleRedraw()
    setDirty(true)
    updateHistoryState()
    bumpInkRevision()
  }, [bumpInkRevision, layerColorOf, pushInkUndo, scheduleRedraw, setDirty, setLayerVisible, updateHistoryState])

  const [layerMoveOpen, setLayerMoveOpen] = useState(false)
  const layerCounts = layersPanelOpen ? countStrokesPerLayer(strokesRef.current, constructionLayers) : {}

  // Commands for pen buttons and shortcuts (lib/constructionCommands.ts).
  useEffect(() => registerConstructionCommands({
    toggleConstructionMode: () => updateDraftingSettings({ constructionMode: !draftingSettingsRef.current.constructionMode }),
    nextConstructionLayer: () => commitLayers(layersRef.current, { active: neighbourLayerId(layersRef.current, activeLayerRef.current, 1), scope: 'view' }),
    previousConstructionLayer: () => commitLayers(layersRef.current, { active: neighbourLayerId(layersRef.current, activeLayerRef.current, -1), scope: 'view' }),
    toggleActiveLayerVisibility: () => {
      const active = layersRef.current.find((layer) => layer.id === activeLayerRef.current)
      if (active) setLayerVisible(active.id, !active.visible)
    },
    toggleAllConstructionVisibility: () => updateDraftingSettings({ showConstruction: !draftingSettingsRef.current.showConstruction }),
  }), [commitLayers, setLayerVisible, updateDraftingSettings])

  // ── AI construction ("Konstruieren", lib/aiConstruct) ─────────────────────────────────────────────
  // The AI card hands over a finished drawing; the ghost follows the pointer and one click places all of it as ONE
  // undo step (with the "KI-Konstruktion" layer when it had to be created).
  const [aiPlacement, setAiPlacement] = useState<{ drawing: ConstructionDrawing; scale: number; finish: (result: PlacementResult) => void } | null>(null)
  const aiPlacementRef = useRef(aiPlacement)
  aiPlacementRef.current = aiPlacement
  const aiPenRef = useRef({ color: penColor, width: penWidth })
  aiPenRef.current = { color: penColor, width: penWidth }
  const placeAiConstruction = useCallback((drawing: ConstructionDrawing, scale: number, at: { x: number; y: number }): PlacementResult => {
    const extentNow = drawingExtent(drawing, { sourceWidth: sourceWidthRef.current, sourceHeight: sourceHeightRef.current, display: readDraftingDisplay(), scale })
    // A figure that reaches below the page makes room first (like the compass); positions are kept in source px across the grow.
    const centerPx = { x: at.x * sourceWidthRef.current, y: Math.max(at.y, extentNow.height / 2) * sourceHeightRef.current }
    if (at.y + extentNow.height / 2 > 1) ensureWriteRoom(at.y + extentNow.height / 2 + 0.01)
    const sw = sourceWidthRef.current
    const sh = sourceHeightRef.current
    const display = readDraftingDisplay()
    const extent = drawingExtent(drawing, { sourceWidth: sw, sourceHeight: sh, display, scale })
    const fit = (value: number, size: number) => (size >= 1 ? 0.5 : Math.min(1 - size / 2, Math.max(size / 2, value)))
    const center = { x: fit(centerPx.x / sw, extent.width), y: extent.height >= 1 ? extent.height / 2 : Math.min(1 - extent.height / 2, Math.max(extent.height / 2, centerPx.y / sh)) }
    // The construction layer: reuse "KI-Konstruktion", else create it (the active layer stays the user's).
    const layersBefore = layersRef.current
    const names = new Set([AI_CONSTRUCTION_LAYER_NAME, translateUiText(AI_CONSTRUCTION_LAYER_NAME)])
    let layers = layersBefore
    let layer = layers.find((candidate) => names.has(candidate.name))
    if (!layer) {
      const created = addLayer(layers, translateUiText(AI_CONSTRUCTION_LAYER_NAME))
      if (created) { layers = created.layers; layer = created.layers.find((candidate) => candidate.id === created.id) }
    }
    if (layer && !layer.visible) layers = patchLayer(layers, layer.id, { visible: true })
    const target = layer ?? layers.find((candidate) => candidate.id === activeLayerRef.current) ?? layers[0]
    const pieces = constructionInk(drawing, {
      center, sourceWidth: sw, sourceHeight: sh, display, scale,
      pen: aiPenRef.current,
      construction: { layerId: target?.id ?? DEFAULT_CONSTRUCTION_LAYER_ID, color: target?.color ?? draftingSettingsRef.current.constructionColor },
      time: Math.round(performance.now()),
    })
    if (!pieces.length) return { placed: false }
    const snapshot = snapshotStrokes(strokesRef.current)
    clearRecognitionScope()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    for (const { stroke } of pieces) strokesRef.current.push(stroke as InkStroke)
    pushInkUndoStep(undoRef.current, snapshot)
    if (layers !== layersBefore) {
      // Undo of this step brings the layer list back as it was (the new layer goes with the strokes).
      layerStepsRef.current.set(snapshot, { layers: layersBefore, active: activeLayerRef.current })
      commitLayers(layers, { scope: 'note' })
      setConstructionView({ layers: layers.map((entry) => ({ id: entry.id, visible: entry.visible, color: entry.color })) })
    }
    endInkRedo()
    committedCanvasDirtyRef.current = true
    bumpInkRevision({ updateTranscript: false })
    setDirty(true)
    updateHistoryState()
    scheduleRedraw()
    return {
      placed: true,
      strokes: pieces.length,
      // Only while this placement is still the latest step: never undo something the user did afterwards.
      undo: () => {
        if (undoRef.current.at(-1) !== snapshot) return false
        undo()
        return true
      },
    }
  }, [bumpInkRevision, clearRecognitionScope, closeMathCorrectionSession, closeMathSolverSelection, commitLayers, ensureWriteRoom, readDraftingDisplay, scheduleRedraw, setDirty, undo, updateHistoryState])

  useEffect(() => {
    const entry: ConstructionBoard = {
    room: () => {
      const display = readDraftingDisplay()
      const widthMm = normToMm(1, sourceWidthRef.current)
      const heightMm = display.height / Math.max(1e-6, pxPerMmOnDisplay(sourceWidthRef.current, display))
      return { width: Math.max(10, widthMm - 16), height: Math.max(10, heightMm - 16) }
    },
    place: (drawing, options) => new Promise<PlacementResult>((resolve) => {
      aiPlacementRef.current?.finish({ placed: false })
      setAiPlacement({ drawing, scale: options.scale, finish: resolve })
    }),
    }
    const unregister = registerConstructionBoard(entry)
    // Split view: the board of the note touched or focused last is the target; closing it leaves the other one.
    const onActivity = (event: Event) => {
      const board = boardRef.current
      const area = board?.closest('.paper-view') ?? board
      if (area && event.target instanceof Node && area.contains(event.target)) activateConstructionBoard(entry)
    }
    window.addEventListener('pointerdown', onActivity, true)
    window.addEventListener('focusin', onActivity, true)
    return () => {
      window.removeEventListener('pointerdown', onActivity, true)
      window.removeEventListener('focusin', onActivity, true)
      unregister()
    }
  }, [readDraftingDisplay])
  // "Select an area" for the AI: the ink of the area is painted again from the strokes, sharp at any zoom.
  useEffect(() => {
    const canvas = committedCanvasRef.current
    if (!canvas) return undefined
    return registerAreaSource(canvas, {
      frame: () => canvas.closest('.unified-paper') ?? surfaceRef.current,
      paint: (window, width, height) => {
        // Nothing to paint yet because the ink is still loading: the caller says so instead of sending a page without it.
        const stillLoading = !inkReadyRef.current && strokesRef.current.length === 0
        if (stillLoading) return Promise.resolve(null)
        return Promise.resolve(paintInkArea({
          strokes: strokesRef.current.map((stroke) => ({ ...stroke, symbolPaths: placedSymbolPaths(stroke) })),
          smoothing: settings.smoothing,
          sourceWidth: sourceWidthRef.current,
          layoutWidth: canvasPixelSizeRef.current.layoutWidth,
        }, window, width, height))
      },
      text: (window) => inkAreaText(searchTranscriptRef.current, strokesRef.current, window, sourceHeightRef.current / Math.max(1, sourceWidthRef.current)),
    })
  }, [settings.smoothing])

  // A board that goes away (another note) ends an open placement.
  useEffect(() => () => aiPlacementRef.current?.finish({ placed: false }), [])

  /** Arrow keys move the selected ink by a small step (Shift: bigger); one undo step per burst of key presses. */
  const nudgeSelectedInk = useCallback((dx: number, dy: number) => {
    const indexes = actionableSelection()
    if (!indexes.length) return
    if (!selectionMovedRef.current || !nudgeBurstRef.current) {
      pushInkUndo()
      selectionOriginRef.current = null
      selectionMovedRef.current = true
    }
    nudgeBurstRef.current = true
    window.clearTimeout(nudgeBurstTimerRef.current)
    nudgeBurstTimerRef.current = window.setTimeout(() => { nudgeBurstRef.current = false }, 700)
    const shift = clampInkSelectionShift(strokesRef.current, indexes, dx, dy)
    commitTransformedInk(moveInkSelection(strokesRef.current, indexes, dx, dy), true)
    setSelectionRect((current) => current && { ...current, x: clamp(current.x + shift.dx), y: clamp(current.y + shift.dy, 0, 8) })
  }, [commitTransformedInk, pushInkUndo])

  /** Paints the selected strokes in `color`, else in the current pen color (one undo step). The pen keeps its own color. */
  const recolorSelectedInk = useCallback((color: string = penColor) => {
    // Construction strokes keep the colour of their layer; only ordinary strokes of the selection are repainted.
    const indexes = new Set(selectedStrokeIndexesRef.current.filter((index) => strokesRef.current[index]?.construction !== true))
    if (!indexes.size || [...indexes].every((index) => strokesRef.current[index].color.toLowerCase() === color.toLowerCase())) return
    pushInkUndo()
    selectionOriginRef.current = null
    selectionMovedRef.current = true
    commitTransformedInk(strokesRef.current.map((stroke, index) => (indexes.has(index) ? { ...stroke, color } : stroke)), true)
  }, [commitTransformedInk, penColor, pushInkUndo])

  /**
   * Turns the selected ink to `total` degrees clockwise from the orientation it had before its first turn (one undo
   * step; `burst` joins key presses in quick succession into one step). 0 gives the original ink back exactly. The
   * whole selection shifts back onto the page if the turn pushed it over an edge; one that cannot fit stays as it was.
   */
  const turnSelectedInkTo = useCallback((total: number, burst = false) => {
    const indexes = actionableSelection()
    const session = indexes.length ? inkTurnSessionFor(indexes) : null
    if (!session) return
    const aspect = sourceHeightRef.current / Math.max(1, sourceWidthRef.current)
    const angle = normalizeInkAngle(total)
    const turn = planInkRotation(session.base, indexes, session.pivotX, session.pivotY, angle, aspect)
    if (!turn) {
      setNotice({ kind: 'info', text: 'Gedreht passt die Auswahl nicht auf die Seite.' })
      return
    }
    if (!burst || !selectionMovedRef.current || !nudgeBurstRef.current) {
      pushInkUndo()
      selectionOriginRef.current = null
      selectionMovedRef.current = true
    }
    if (burst) {
      nudgeBurstRef.current = true
      window.clearTimeout(nudgeBurstTimerRef.current)
      nudgeBurstTimerRef.current = window.setTimeout(() => { nudgeBurstRef.current = false }, 700)
    }
    commitTransformedInk(rotateInkSelection(strokesRef.current, session.base, indexes, turn, aspect), true)
    turnSessionRef.current = { ...session, strokes: strokesRef.current, total: angle, shiftX: turn.dx, shiftY: turn.dy }
    const rect = boundsOfInkIndexes(strokesRef.current, indexes, inkExtentOf)
    if (rect) setSelectionRect(rect)
    fitPageToInk()
  }, [commitTransformedInk, fitPageToInk, inkExtentOf, inkTurnSessionFor, pushInkUndo])

  /** Turns the selected ink by `degrees` (90: a quarter turn clockwise) about the point it was first turned about. */
  const rotateSelectedInk = useCallback((degrees: number, burst = false) => {
    const indexes = actionableSelection()
    const session = indexes.length ? inkTurnSessionFor(indexes) : null
    if (session) turnSelectedInkTo(session.total + degrees, burst)
  }, [inkTurnSessionFor, turnSelectedInkTo])

  /** The selection box element: the floating bar next to it and the rotate handle's side follow it. */
  const [selectionBox, setSelectionBox] = useState<HTMLElement | null>(null)
  /** The typed angle while the handle's angle field is open (null: closed). */
  const [angleEdit, setAngleEdit] = useState<string | null>(null)
  useEffect(() => { if (!selectionRect) setAngleEdit(null) }, [selectionRect])

  const openAngleEditor = () => {
    const indexes = actionableSelection()
    const session = indexes.length ? inkTurnSessionFor(indexes) : null
    angleDoneRef.current = false
    setAngleEdit(String(session ? shownTurnAngle(session.total) : 0))
  }

  /** Keys on the rotate handle: arrows turn by 1 degree (Shift: 15), Home gives the original orientation back, Enter types an angle. */
  const turnHandleKey = (event: { key: string; shiftKey: boolean; preventDefault: () => void; stopPropagation: () => void }) => {
    const step = event.shiftKey ? 15 : 1
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') rotateSelectedInk(step, true)
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') rotateSelectedInk(-step, true)
    else if (event.key === 'Home') turnSelectedInkTo(0)
    else if (event.key === 'Enter' || event.key === 'F2') openAngleEditor()
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  /** The typed angle is applied once: Enter or a click elsewhere. Empty or invalid input leaves the selection alone. */
  const angleDoneRef = useRef(false)
  const commitAngleEdit = (cancel: boolean) => {
    if (angleDoneRef.current) return
    angleDoneRef.current = true
    const text = (angleEdit ?? '').trim().replace(',', '.')
    const value = text === '' ? Number.NaN : Number(text)
    setAngleEdit(null)
    if (cancel || !Number.isFinite(value)) return
    const indexes = actionableSelection()
    const session = indexes.length ? inkTurnSessionFor(indexes) : null
    const typed = Math.round(value * 10) / 10
    // The same angle again is no edit (and no undo step).
    if (session && shownTurnAngle(session.total) === shownTurnAngle(typed)) return
    turnSelectedInkTo(typed)
  }

  const angleEditorKey = (event: { key: string; preventDefault: () => void; stopPropagation: () => void }) => {
    event.stopPropagation()
    if (event.key === 'Escape') { event.preventDefault(); commitAngleEdit(true); keepBoardKeys(); return }
    if (event.key !== 'Enter') return
    event.preventDefault()
    commitAngleEdit(false)
    keepBoardKeys()
  }

  /** Lays the dial of marks around the pivot for a turn drag: marks every 15 degrees, fixed in the page's frame. */
  const armInkTurnDial = (box: HTMLElement, session: InkTurnSession, origin: SelectionRect) => {
    const overlay = pageOverlayRef.current
    if (!overlay) return
    const width = overlay.clientWidth
    const height = overlay.clientHeight
    const px = session.pivotX + session.shiftX
    const py = session.pivotY + session.shiftY
    let far = 0
    for (const cx of [origin.x, origin.x + origin.width]) for (const cy of [origin.y, origin.y + origin.height]) far = Math.max(far, Math.hypot((cx - px) * width, (cy - py) * height))
    const zoom = Math.max(0.05, viewZoomRef.current)
    box.style.setProperty('--dial-r', `${Math.max(far + 34 / zoom, 76 / zoom)}px`)
    const left = `${(px - origin.x) / Math.max(1e-6, origin.width) * 100}%`
    const top = `${(py - origin.y) / Math.max(1e-6, origin.height) * 100}%`
    for (const part of box.querySelectorAll<HTMLElement>('.lw-selection-dial, .lw-selection-axis')) { part.style.left = left; part.style.top = top }
    box.querySelectorAll<HTMLElement>('.lw-selection-dial b').forEach((mark, index) => mark.style.setProperty('--a', `${index * 15 - session.total}deg`))
  }

  /** After a click in the selection's action bar the board keeps the keys (Ctrl+Z, Ctrl+R, arrows), even if the bar goes. */
  const keepBoardKeys = () => requestAnimationFrame(() => boardRef.current?.focus({ preventScroll: true }))

  /** Ctrl+A in the select tool: every stroke on the page becomes the selection. */
  const selectAllInk = useCallback(() => {
    // Construction strokes of locked or hidden layers stay out, as with the lasso loop.
    const all = selectableIndexes(strokesRef.current, strokesRef.current.map((_, index) => index), layersRef.current, draftingSettingsRef.current.showConstruction)
    const bounds = all.length ? boundsOfInkIndexes(strokesRef.current, all, inkExtentOf) : null
    if (!bounds) return
    selectionOriginRef.current = null
    selectionMovedRef.current = false
    selectedStrokeIndexesRef.current = all
    setSelectionMode(false)
    setSelectionPurpose('edit')
    setSelectionRect(bounds)
  }, [inkExtentOf])

  const beginSelectionRecognition = useCallback(() => {
    if (!settings.experimentalHandwritingToText) {
      setNotice({ kind: 'info', text: 'Handschrift zu Text ist experimentell und in den Einstellungen ausgeschaltet.' })
      return
    }
    closeMathSolverSelection()
    closeMathCorrectionSession()
    setMathCorrectorEnabled(false)
    recognitionStrokesRef.current = null
    setRecognitionScope('selection')
    setSelectionMode(true)
    setSelectionPurpose('conversion')
    setSelectionRect(null)
    closeConversion()
    setTokens([])
    setCorrection('')
    setAutomaticResult(null)
    requestAnimationFrame(() => boardRef.current?.focus({ preventScroll: true }))
  }, [closeConversion, closeMathCorrectionSession, closeMathSolverSelection, settings.experimentalHandwritingToText])

  const updateHiddenTranscript = useCallback(async () => {
    if (exportingCanvasRef.current) return
    if (!settings.experimentalHandwritingToText) return
    const currentHandwriting = handwritingStrokes(strokesRef.current)
    if (!currentHandwriting.length) return
    const learningRun = ++contextualLearningRunRef.current
    try {
      const [loaded, recognitionEngine] = await Promise.all([
        resourcesRef.current ?? loadRecognitionResources(),
        loadRecognitionModule(),
      ])
      if (!loaded.model.length) return
      resourcesRef.current = loaded
      const currentStrokeCount = currentHandwriting.length
      const previousStrokeCount = indexedStrokeCountRef.current
      const plan = planTranscriptRun({
        strokeCount: currentStrokeCount,
        previousStrokeCount,
        needsFullRebuild: transcriptNeedsFullRebuildRef.current,
        hasUnpositionedLines: hasUnpositionedTranscriptLines(searchTranscriptRef.current),
      })
      const strokeCenters = currentHandwriting.map(strokeCenterY)
      // A band run reads every stroke of the page rows around the new ink, so
      // the lines it replaces are re-read from all of their strokes.
      const band = plan.mode === 'band' ? bandStrokeIndexes(strokeCenters, plan.recentStart) : null
      if (band && !band.indexes.length) {
        indexedStrokeCountRef.current = currentStrokeCount
        transcriptNeedsFullRebuildRef.current = false
        return
      }
      const recognitionStrokes = snapshotStrokes(
        band ? band.indexes.map((index) => currentHandwriting[index]) : currentHandwriting,
      )
      const chunks = backgroundRecognitionChunks(recognitionStrokes, sourceHeight)
      const textTokens: RecognitionToken[] = []
      const transcriptEntries: TranscriptEntry[] = []
      for (const chunk of chunks) {
        const chunkY = chunk.reduce((sum, stroke) => sum + strokeCenterY(stroke), 0) / Math.max(1, chunk.length)
        const addEntries = (value: string, polish: boolean) => {
          for (const part of value.split('\n')) {
            const text = polish ? polishRecognizedText(part, lineLanguage) : part
            if (text.trim()) transcriptEntries.push({ y: chunkY, text })
          }
        }
        if (learningRun !== contextualLearningRunRef.current || document.hasFocus()) return
        await waitForBackgroundIdle()
        if (learningRun !== contextualLearningRunRef.current || document.hasFocus()) return
        const automatic = mode === 'auto'
          ? recognitionEngine.recognizeAutomaticExpression(
            chunk,
            loaded.model,
            loaded.labels,
            loaded.layoutExamples,
            recognitionLanguage,
            settings.lastRecognitionMode,
          )
          : null
        const backgroundMode = automatic?.mode ?? activeMode
        const ambiguousAutomaticMode = Boolean(automatic && automatic.mathScore - automatic.textScore < 2.2)
        const decisiveAutomaticMath = Boolean(automatic && hasDecisiveMathLayout(automatic.mathValue))
        const couldBeMisclassifiedText = Boolean(automatic && mode === 'auto' && !decisiveAutomaticMath)
        if (backgroundMode === 'text' || ambiguousAutomaticMode || couldBeMisclassifiedText) {
          const chunkTextTokens = automatic?.mode === 'text'
            ? automatic.tokens
            : recognitionEngine.recognizeExpression(
                chunk,
                loaded.model,
                loaded.labels,
                'text',
                loaded.layoutExamples,
                recognitionLanguage,
              )
          const hasPersonalTextEvidence = chunkTextTokens.some((token) => (
            (token.personalSupport ?? 0) > 0 ||
            token.alternatives.some((alternative) => (alternative.personalSupport ?? 0) > 0)
          ))
          let neuralValue = ''
          try {
            const [{ recognizeInk }, { activateInkPersonalization }] = await Promise.all([
              import('../lib/inkRecognition'),
              import('../lib/inkPersonalization'),
            ])
            await activateInkPersonalization(recognitionLanguage).catch(() => null)
            const ink = await recognizeInk(
              chunk,
              recognitionLanguage,
              sourceWidth,
              sourceHeight,
              // Nothing tells the user what a search cannot find, so it finds everything.
              { readEverything: true },
            )
            const inkModeAssessment = assessNeuralTextModeCandidate(
              ink.text,
              recognitionLanguage,
              ink,
              automatic,
            )
            const letters = inkModeAssessment.letters
            const minimumConfidence = backgroundMode === 'text'
              ? hasPersonalTextEvidence ? 0 : 32
              : 54
            if (
              ink.confidence >= minimumConfidence
              && letters >= (backgroundMode === 'text' ? 1 : 3)
              && inkModeAssessment.wordLike
              && !inkModeAssessment.explicitFormulaSyntax
              && (backgroundMode === 'text' || inkModeAssessment.shouldUseText)
            ) {
              neuralValue = ink.text.trim()
            }
          } catch {
            // The classic local recognizer remains a bounded offline fallback.
          }
          if (neuralValue) {
            addEntries(neuralValue, true)
          } else if (automatic?.mode === 'math') {
            const mathValue = automatic.value.trim()
            if (mathValue) addEntries(mathValue, false)
          } else {
            textTokens.push(...chunkTextTokens)
            const textValue = (automatic?.mode === 'text'
              ? automatic.value
              : recognitionEngine.recognizedSentence(chunkTextTokens)).trim()
            if (textValue) addEntries(textValue, true)
          }
        } else {
          const mathTokens = automatic?.mode === 'math'
            ? automatic.tokens
            : recognitionEngine.recognizeExpression(
              chunk,
              loaded.model,
              loaded.labels,
              'math',
              loaded.layoutExamples,
              recognitionLanguage,
            )
          const mathValue = (automatic?.mode === 'math'
            ? automatic.value
            : recognitionEngine.recognizedLatex(mathTokens, loaded.layoutExamples)).trim()
          if (mathValue) addEntries(mathValue, false)
        }
      }
      if (learningRun !== contextualLearningRunRef.current) return
      searchTranscriptRef.current = mergeTranscriptRun({
        existing: searchTranscriptRef.current,
        fresh: transcriptEntries,
        mode: plan.mode,
        band: band ?? undefined,
        pruneToStrokeYs: plan.prune ? strokeCenters : undefined,
      })
      setMarginTranscript(searchTranscriptRef.current)
      transcriptUpdatedAtRef.current = new Date().toISOString()
      indexedStrokeCountRef.current = currentHandwriting.length
      transcriptNeedsFullRebuildRef.current = false
      const learning = await learnFromContextualRecognition(
        textTokens,
        recognitionLanguage,
        loaded.labels,
      )
      if (learning.learnedSamples > 0 && learningRun === contextualLearningRunRef.current) {
        const refreshed = await loadRecognitionResources(true)
        resourcesRef.current = refreshed
        if (mountedRef.current) setResources(refreshed)
      }
    } catch (error) {
      // Background indexing must never interrupt freehand writing.
      console.error('Unsichtbares Handschrift-Transkript konnte nicht aktualisiert werden.', error)
    }
  }, [activeMode, mode, settings.experimentalHandwritingToText, settings.lastRecognitionMode, recognitionLanguage, sourceHeight])

  // Large pages: write each stroke's save JSON while the pen rests, so the
  // autosave below joins cached text instead of stringifying every sample
  // after a page grow. Not part of the save queue: a flush never waits on it.
  useEffect(() => {
    if (revision === 0 || !dirtyRef.current) return
    if (!inkPagePersists(strokesRef.current.length, inkRecordExists())) return
    return warmStrokeJsonWhenIdle(() => strokesRef.current)
  }, [inkRecordExists, revision])

  useEffect(() => {
    if (revision === 0 || !dirtyRef.current) return
    if (!inkPagePersists(strokesRef.current.length, inkRecordExists())) return
    let idleId: number | null = null
    let saveTimer = 0
    const waitForRest = () => {
      saveTimer = window.setTimeout(() => {
        if (activeStrokeRef.current && autosaveWaitsForStroke(performance.now(), dirtySinceRef.current, lastPenStroke.at, () => inkPageIsHeavy(strokesRef.current))) {
          waitForRest()
          return
        }
        idleId = window.requestIdleCallback(() => { void saveDrawing(false, true) }, { timeout: 2_500 })
      }, autosaveDelayMs(performance.now(), dirtySinceRef.current))
    }
    waitForRest()
    return () => {
      window.clearTimeout(saveTimer)
      if (idleId !== null) window.cancelIdleCallback(idleId)
    }
  }, [inkRecordExists, revision, saveDrawing])

  // Apps without the line model (the web app) still read the newest pieces of the page with the glyph recognizer.
  useEffect(() => {
    if (transcriptRevision === 0 || !strokesRef.current.length || canReadPages()) return
    let cancelled = false
    let ready = false
    let idleId: number | null = null
    const runDuringIdle = () => {
      if (cancelled || document.hasFocus() || idleId !== null) return
      idleId = window.requestIdleCallback(() => {
        idleId = null
        if (cancelled || document.hasFocus()) return
        void updateHiddenTranscript().finally(() => {
          if (!cancelled && mountedRef.current) void saveDrawing(false, true)
        })
      }, { timeout: 3_000 })
    }
    const handleActivity = () => {
      if (document.hasFocus()) {
        contextualLearningRunRef.current += 1
      }
      if (document.hasFocus() && idleId !== null) {
        window.cancelIdleCallback(idleId)
        idleId = null
      } else if (!document.hasFocus() && ready) {
        runDuringIdle()
      }
    }
    document.addEventListener('visibilitychange', handleActivity)
    window.addEventListener('focus', handleActivity)
    window.addEventListener('blur', handleActivity)
    const transcriptTimer = window.setTimeout(() => {
      ready = true
      runDuringIdle()
    }, 4_000)
    return () => {
      cancelled = true
      window.clearTimeout(transcriptTimer)
      if (idleId !== null) window.cancelIdleCallback(idleId)
      document.removeEventListener('visibilitychange', handleActivity)
      window.removeEventListener('focus', handleActivity)
      window.removeEventListener('blur', handleActivity)
    }
  }, [saveDrawing, transcriptRevision, updateHiddenTranscript])

  /** The formulas the glyph recognizer finds on a page that is no prose, a few strokes at a time. */
  const readFormulas = useCallback(async (strokes: Stroke[], stop: () => boolean) => {
    const found: Array<{ y: number; text: string }> = []
    const [loaded, recognitionEngine] = await Promise.all([resourcesRef.current ?? loadRecognitionResources(), loadRecognitionModule()])
    if (!loaded.model.length) return found
    for (const chunk of backgroundRecognitionChunks(strokes as InkStroke[], sourceHeightRef.current)) {
      await waitForBackgroundIdle()
      if (stop()) return []
      const read = recognitionEngine.recognizeAutomaticExpression(chunk, loaded.model, loaded.labels, loaded.layoutExamples, recognitionLanguage, 'math')
      const text = read.mode === 'math' ? read.value.trim() : ''
      if (text) found.push({ y: chunk.reduce((sum, stroke) => sum + strokeCenterY(stroke), 0) / chunk.length, text })
    }
    return found
  }, [recognitionLanguage])

  usePageReading(`${openedRevision}:${transcriptRevision}`, inkEditedRef, openedInkKeyRef, {
    language: recognitionLanguage,
    strokes: () => snapshotStrokes(handwritingStrokes(strokesRef.current)),
    page: () => ({ width: sourceWidthRef.current, height: sourceHeightRef.current }),
    busy: () => exportingCanvasRef.current || isRecognizing || activeStrokeRef.current !== null || inkLoadBlocksSave(),
    keepInNote: settings.experimentalHandwritingToText,
    formulas: readFormulas,
    transcript: () => searchTranscriptRef.current,
    store: (transcript) => {
      // A live note this device may only read is never written to.
      if (liveNoteRef.current && !liveNoteRef.current.canWrite) return
      searchTranscriptRef.current = transcript
      setMarginTranscript(transcript)
      transcriptUpdatedAtRef.current = new Date().toISOString()
      void saveDrawing(false, true)
    },
  })

  const changeRecognitionMode = useCallback((nextMode: RecognitionPreference) => {
    if (nextMode === mode) return
    setMode(nextMode)
    setTokens([])
    setCorrection('')
    setAutomaticResult(null)
    if (nextMode !== 'auto') setRecognizedMode(nextMode)
    onSettingsChange?.(nextMode === 'auto'
      ? { recognitionMode: 'auto' }
      : { recognitionMode: nextMode, lastRecognitionMode: nextMode })
    const scopedStrokes = handwritingStrokes(recognitionStrokesRef.current ?? strokesRef.current)
    // The glyph model may not be loaded yet (the line model read the page alone): `recognize` loads it when it needs it.
    if (scopedStrokes.length) void recognize(nextMode, scopedStrokes)
  }, [mode, onSettingsChange, recognize])

  const updateToken = useCallback((tokenId: string, labelId: string) => {
    const activeResources = resourcesRef.current
    const recognitionEngine = loadedRecognitionModule
    const sentence = (list: RecognitionToken[]) => recognitionEngine?.recognizedSentence(list)
      ?? list.filter((token) => !token.isLayout).map((token) => token.char).join('')
    /** Changes the picked character in the text on the card; what the user typed or read too stays. */
    const place = (before: string, after: string) => {
      const text = placePickedCharacter(before, after, correctionRef.current)
      if (text === null) setNotice({ kind: 'info', text: 'Diese Stelle ist in deinem Text nicht mehr eindeutig. Dein Text bleibt, wie er ist.' })
      else setCorrection(text)
      return text !== null
    }
    if (isInkLabelId(labelId)) {
      // Ink readings learn on insert, from whole corrected lines, not from single glyphs.
      const next = tokens.map((token) => token.id === tokenId ? correctInkToken(token, labelId) ?? token : token)
      if (place(inkTokensText(tokens), inkTokensText(next))) setTokens(next)
      return
    }
    const label = activeResources?.labels.find((entry) => entry.id === labelId) ?? BASE_CATALOG.find((entry) => entry.id === labelId)
    if (!label) return
    const sourceToken = tokens.find((token) => token.id === tokenId)
    if (!sourceToken || sourceToken.labelId === label.id) return
    const correctedToText = (
      label.category === 'uppercase' ||
      label.category === 'lowercase' ||
      label.category === 'german'
    )
    const learningMode: RecognitionMode = correctedToText ? 'text' : activeMode
    const next = tokens.map((token) => token.id === tokenId ? {
      ...token,
      labelId: label.id,
      char: label.char,
      name: label.name,
      latex: label.latex,
      confidence: token.alternatives.find((alternative) => alternative.labelId === label.id)?.confidence ?? token.confidence,
      context: undefined,
    } : token)
    const correctedToSingleTextLetter = mode === 'auto' && correctedToText && next.filter((token) => !token.isLayout).length === 1
    const latex = (list: RecognitionToken[]) => (
      recognitionEngine?.recognizedLatex(list, activeResources?.layoutExamples ?? [])
        ?? list.filter((token) => !token.isLayout).map((token) => token.latex || token.char).join('')
    )
    const card = pickedCardTexts(tokens, next, { math: activeMode === 'math', becomesText: correctedToSingleTextLetter }, { latex, sentence })
    if (!place(card.before, card.after)) return
    setTokens(next)
    if (correctedToSingleTextLetter) {
      setRecognizedMode('text')
      setAutomaticResult((currentResult) => currentResult ? {
        ...currentResult,
        confidence: 100,
        reason: 'bestätigte manuelle Korrektur',
        textScore: Math.max(currentResult.textScore, currentResult.mathScore + 1),
      } : currentResult)
      onSettingsChange?.({ recognitionMode: 'auto', lastRecognitionMode: 'text' })
    }
    if (activeResources) {
      void learnFromRecognitionCorrection(
        [sourceToken],
        learningMode === 'math' ? label.latex || label.char : label.char,
        learningMode,
        activeResources.labels,
        activeResources.layoutExamples,
      ).then(async (learningResult) => {
        if (!learningResult.learnedSamples && !learningResult.learnedLayouts) return
        const refreshed = await loadRecognitionResources(true)
        resourcesRef.current = refreshed
        if (mountedRef.current) {
          setResources(refreshed)
          onTrainingChanged?.(refreshed.sampleCount)
        }
      }).catch(() => {
        // Learning can fail quietly. The chosen character is already in the result.
      })
    }
  }, [activeMode, mode, onSettingsChange, onTrainingChanged, tokens])

  /**
   * Takes the ink a conversion read off the page, as part of that conversion's undo step. Everything else stays: drawings,
   * marks, what was written since. False when the step was taken back meanwhile or nothing of that ink is left.
   */
  const removeConvertedInk = useCallback((step: ConversionStep, converted: { page: InkStroke[]; read: Set<number> }) => {
    const stepAt = undoRef.current.findIndex((entry) => conversionStepsRef.current.get(entry) === step)
    if (stepAt < 0) return false
    const { page, read } = converted
    const entry = undoRef.current[stepAt]
    // The strokes can be other objects by now (tidied writing, a page put back after an export): then their place counts.
    const samePage = entry.length === page.length && entry.every((stroke, index) => stroke === page[index] || stroke.points.length === page[index].points.length)
    const wanted = new Set(page.filter((_stroke, index) => read.has(index)))
    const gone = new Set(entry.filter((stroke, index) => (samePage ? read.has(index) : wanted.has(stroke))))
    if (!gone.size) return false
    const without = (strokes: InkStroke[]) => strokes.filter((stroke) => !gone.has(stroke))
    step.cleared = true
    undoRef.current = undoRef.current.map((item, index) => (index > stepAt ? carryStepEntries(item, without(item), stepMapsRef.current) : item))
    beforeGestureRef.current = without(beforeGestureRef.current)
    if (pendingSolverTapRef.current) pendingSolverTapRef.current.snapshot = without(pendingSolverTapRef.current.snapshot)
    strokesRef.current = without(strokesRef.current)
    selectedStrokeIndexesRef.current = []
    selectionOriginRef.current = null
    selectionMovedRef.current = false
    clearRecognitionScope()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    setTokens([])
    setCorrection('')
    setAutomaticResult(null)
    searchTranscriptRef.current = ''
    transcriptUpdatedAtRef.current = null
    bumpInkRevision()
    setDirty(true)
    updateHistoryState()
    fitPageToInk()
    return true
  }, [bumpInkRevision, clearRecognitionScope, closeMathCorrectionSession, closeMathSolverSelection, fitPageToInk, setDirty, updateHistoryState])

  const insertConversion = useCallback(async () => {
    const cleaned = correction.trim().replace(/^\$+|\$+$/gu, '')
    if (!cleaned) return
    setNotice(null)
    // The text of an undone conversion still waits for its ink to be saved: it goes first, or the same words would stand
    // there twice and an undo could not tell them apart.
    if (textAfterRef.current.length) {
      if (insertingRef.current > 0) return
      insertingRef.current += 1
      try { await saveDrawing(false, true) } finally { insertingRef.current -= 1 }
      if (!mountedRef.current) return
      if (textAfterRef.current.length) {
        setNotice({ kind: 'error', text: 'Handschrift konnte nicht automatisch gespeichert werden – neuer Versuch folgt.' })
        return
      }
    }
    const inkConversion = inkConversionRef.current // of this text: a run may end while it is inserted
    const pageConversion = activeMode === 'text' ? pageConversionRef.current : null
    const converted = convertedInkRef.current
    insertingRef.current += 1
    try {
      const inserted = onInsertMarkdown(activeMode === 'math' ? `$${cleaned}$` : cleaned)
      if (!inserted) {
        throw new Error('Öffne zuerst eine Notiz, damit die Konvertierung eingefügt werden kann.')
      }
      // The insertion is one step of the pen's history: Ctrl+Z takes the text out and brings its ink back.
      const step: ConversionStep = { text: inserted, cleared: false, transcript: searchTranscriptRef.current, transcriptAt: transcriptUpdatedAtRef.current }
      const entry = snapshotStrokes(strokesRef.current)
      conversionStepsRef.current.set(entry, step)
      pushInkUndoStep(undoRef.current, entry)
      endInkRedo()
      updateHistoryState()
      // The card's button gives the keys back to the board.
      lastUsedBoard = boardRef.current
      keepBoardKeys()
      // The ink only goes once its text is in the file.
      const textSaved = settings.keepDrawingAfterInsert ? null : inserted.save()

      const loaded = resourcesRef.current
      if (inkConversion && activeMode === 'text') {
        inkConversionRef.current = null
        setConversionLeftOut({ words: 0, drawing: false, include: {} })
        void import('../lib/inkPersonalization').then(({ recordInkConversion }) => recordInkConversion(
          inkConversion.result,
          inkConversion.strokes,
          cleaned,
          recognitionLanguage,
          sourceWidth,
          sourceHeight,
        )).then((recorded) => {
          if (recorded && mountedRef.current) onTrainingChanged?.(resourcesRef.current?.sampleCount ?? 0)
        }).catch(() => {
          // Recording training lines is optional; the inserted text is already saved.
        })
      } else if (loaded && tokens.length && !wholeFormulaResult && !tokens.some(isInkToken)) {
        try {
          const learningResult = await learnFromRecognitionCorrection(
            tokens,
            cleaned,
            activeMode,
            loaded.labels,
            loaded.layoutExamples,
          )
          if (learningResult.learnedSamples || learningResult.learnedLayouts) {
            const refreshed = await loadRecognitionResources(true)
            resourcesRef.current = refreshed
            setResources(refreshed)
            onTrainingChanged?.(refreshed.sampleCount)
          }
        } catch {
          // Das Einfügen darf nie an optionalem lokalem Nachlernen scheitern.
        }
      }

      searchTranscriptRef.current = transcriptAfterConversion(searchTranscriptRef.current, cleaned, pageConversion ? 'page' : 'selection', pageConversion ?? undefined)
      transcriptUpdatedAtRef.current = new Date().toISOString()
      if (pageConversion) {
        indexedStrokeCountRef.current = handwritingStrokes(strokesRef.current).length
        transcriptNeedsFullRebuildRef.current = false
      }
      if (textSaved) {
        const safe = await textSaved.catch(() => false)
        await waitForCanvasExport()
        if (!mountedRef.current) return
        if (!safe) setNotice({ kind: 'error', text: 'Der eingefügte Text konnte nicht gespeichert werden. Die Handschrift bleibt stehen.' })
        else if (converted && !converted.whole) setNotice({ kind: 'info', text: 'Die Seite wurde nicht ganz gelesen. Die Handschrift bleibt stehen.' })
        else if (converted) removeConvertedInk(step, converted)
      }
      await saveDrawing(false, true)
    } catch (error) {
      if (mountedRef.current) {
        setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Konvertierung konnte nicht eingefügt werden.' })
      }
    } finally {
      insertingRef.current -= 1
    }
  }, [activeMode, correction, onInsertMarkdown, onTrainingChanged, recognitionLanguage, removeConvertedInk, saveDrawing, settings.keepDrawingAfterInsert, sourceHeight, sourceWidth, tokens, updateHistoryState, waitForCanvasExport, wholeFormulaResult])

  const importTraining = useCallback(async (file: File) => {
    setIsImporting(true)
    setNotice(null)
    try {
      const result = await importGlyphenWerkZip(file)
      const loaded = await loadRecognitionResources(true)
      resourcesRef.current = loaded
      setResources(loaded)
      onTrainingChanged?.(loaded.sampleCount)
      const importedCount = result.importedSamples + result.importedLayoutExamples + result.importedLabels
      const warning = result.warnings[0] ? ` ${result.warnings[0]}` : ''
      setNotice(importedCount > 0 ? {
        kind: 'success',
        text: `${result.importedSamples} Zeichen und ${result.importedLayoutExamples} Layout-Beispiele importiert.${warning}`,
      } : {
        kind: 'info',
        text: `Keine neuen Trainingsbeispiele gespeichert; vorhandene Duplikate wurden ausgelassen.${warning}`,
      })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Training konnte nicht importiert werden.' })
    } finally {
      if (mountedRef.current) setIsImporting(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }, [onTrainingChanged])

  const resetTraining = useCallback(async () => {
    const message = 'Lokales Handschrift-Training wirklich vollständig löschen? Diese Aktion entfernt alle importierten und durch Korrekturen gelernten Beispiele dauerhaft.'
    const confirmed = confirmDestructive ? await confirmDestructive(message) : false
    if (!confirmed) return
    setIsResettingTraining(true)
    setNotice(null)
    try {
      await clearHandwritingTraining()
      const loaded = await loadRecognitionResources(true)
      resourcesRef.current = loaded
      setResources(loaded)
      onTrainingChanged?.(loaded.sampleCount)
      setNotice({ kind: 'success', text: 'Lokales Handschrift-Training wurde vollständig zurückgesetzt.' })
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Training konnte nicht zurückgesetzt werden.',
      })
    } finally {
      if (mountedRef.current) setIsResettingTraining(false)
    }
  }, [confirmDestructive, onTrainingChanged])

  const mathPreview = useMemo(() => {
    if (activeMode !== 'math' || !correction.trim() || !katexModule) return ''
    const latex = correction.trim().replace(/^\$+|\$+$/gu, '')
    try {
      return katexModule.default.renderToString(latex, {
        displayMode: true,
        throwOnError: false,
        strict: false,
        trust: false,
        maxExpand: 1000, maxSize: 50,
        output: 'htmlAndMathml',
      })
    } catch {
      return ''
    }
  }, [activeMode, correction, katexModule])

  const runMathSolverAction = useCallback(async (action: MathSolverAction) => {
    const selection = mathSolverSelection
    const inspection = mathSolverInspection.inspection
    if (!selection || selection.status !== 'ready' || !inspection) return
    const variable = action === 'solve' ? (mathSolverVariable || inspection.variables[0]) : undefined
    // Closing the popover (or opening another selection) bumps the run id: a solve that finishes afterwards writes nothing.
    const runId = mathSolverRunRef.current
    setIsMathSolving(true)
    setNotice(null)
    try {
      const { solveMathExpressionSafely } = await import('../lib/mathSolverClient')
      const result = await solveMathExpressionSafely(mathSolverInput, action, variable)
      if (runId !== mathSolverRunRef.current) return
      const loaded = resourcesRef.current ?? await loadRecognitionResources()
      if (runId !== mathSolverRunRef.current) return
      if (!loaded.sampleCount || !loaded.samples.length) {
        throw new Error('Für die handschriftliche Ausgabe fehlt dein GlyphenWerk-Training.')
      }
      resourcesRef.current = loaded
      setResources(loaded)

      const glyphHeights = selection.tokens
        .filter((token) => !token.isLayout && token.bbox[3] > 0.008 && token.bbox[3] < 0.12)
        .map((token) => token.bbox[3] * sourceHeight)
      const inferredFontSize = clamp((median(glyphHeights) || 26) / 0.73, 22, 58)
      const previousFormat = [...mathSolverHistoryRef.current]
        .reverse()
        .find((entry) => entry.action === action)
      const fontSize = previousFormat
        ? clamp(inferredFontSize * 0.7 + previousFormat.fontSize * 0.3, 20, 60)
        : inferredFontSize
      const lineSpacing = previousFormat?.lineSpacing ?? 1.42
      const selectionLeft = selection.rect.x * sourceWidth
      const selectionRight = (selection.rect.x + selection.rect.width) * sourceWidth
      const selectionTop = selection.rect.y * sourceHeight
      const selectionBottom = (selection.rect.y + selection.rect.height) * sourceHeight
      const estimatedResultWidth = continuationText(result, 'same-line').length * fontSize * 0.48
      let placement: Exclude<MathSolverPlacement, 'auto'> = mathSolverPlacement === 'auto'
        ? previousFormat?.placement
          ?? (action === 'solve' || result.normalizedInput.includes('=') || selectionRight + estimatedResultWidth + 52 > sourceWidth
            ? 'next-line'
            : 'same-line')
        : mathSolverPlacement

      const baselineCandidates = selection.tokens
        .filter((token) => !token.isLayout && token.bbox[3] >= (median(glyphHeights) / sourceHeight || 0.014) * 0.62)
        .map((token) => (token.bbox[1] + token.bbox[3]) * sourceHeight)
      const sourceBaseline = median(baselineCandidates) || selectionTop + (selectionBottom - selectionTop) * 0.76
      const createResult = (targetPlacement: Exclude<MathSolverPlacement, 'auto'>) => {
        const text = adaptMathTextToSamples(continuationText(result, targetPlacement), loaded.samples)
        const sameLine = targetPlacement === 'same-line'
        const options = {
          fontSize,
          lineSpacing,
          variation: 0.5,
          connectLetters: false,
          color: penColor,
          baseWidth: penWidth,
          pressureEnabled: settings.pressureEnabled,
          seed: createHandwritingSeed(),
          marginLeft: sameLine ? selectionRight + 14 : Math.max(44, selectionLeft),
          marginRight: 44,
          marginTop: 18,
          marginBottom: 42,
          startY: sameLine ? sourceBaseline : selectionBottom + fontSize * 1.02,
        }
        return {
          text,
          generated: sameLine
            ? synthesizeHandwriting(text, loaded.samples, options, { width: sourceWidth, height: sourceHeight })
            : synthesizeHandwritingToFit(text, loaded.samples, options, { width: sourceWidth, height: sourceHeight }, 18),
        }
      }

      let synthesis = createResult(placement)
      if (placement === 'same-line' && synthesis.generated.lineCount > 1) {
        placement = 'next-line'
        synthesis = createResult(placement)
      }
      if (synthesis.generated.missingCharacters.length) {
        const missing = synthesis.generated.missingCharacters.slice(0, 8).map((char) => char === ' ' ? 'Leerzeichen' : `„${char}“`).join(', ')
        throw new Error(`Für die handschriftliche Lösung fehlen Trainingszeichen: ${missing}. Ergänze sie in GlyphenWerk und importiere das Training erneut.`)
      }
      if (synthesis.generated.overflow || !synthesis.generated.strokes.length) {
        throw new Error('Unter oder neben dem Ausdruck ist auf dieser Seite nicht genug Platz für die vollständige Lösung.')
      }

      pushInkUndoStep(undoRef.current, snapshotStrokes(strokesRef.current))
      endInkRedo()
      strokesRef.current = [...strokesRef.current, ...synthesis.generated.strokes]
      const transcript = [result.normalizedInput, ...result.steps.map((step) => step.display)].join(' ')
      searchTranscriptRef.current = [searchTranscriptRef.current, transcript].filter(Boolean).join('\n')
      transcriptUpdatedAtRef.current = new Date().toISOString()
      indexedStrokeCountRef.current = handwritingStrokes(strokesRef.current).length
      transcriptNeedsFullRebuildRef.current = false
      mathSolverHistoryRef.current = [...mathSolverHistoryRef.current, {
        action,
        input: result.normalizedInput,
        output: result.steps.map((step) => step.expression),
        placement,
        fontSize,
        lineSpacing,
        createdAt: new Date().toISOString(),
      }].slice(-24)
      saveSharedMathSolverHistory(mathSolverHistoryRef.current)
      setTokens([])
      setCorrection('')
      setAutomaticResult(null)
      bumpInkRevision({ updateTranscript: false })
      setDirty(true)
      updateHistoryState()
      scheduleRedraw()
      closeMathSolverSelection()
      setNotice({
        kind: 'success',
        text: placement === 'same-line'
          ? `${mathSolverActionLabel[action]} lokal berechnet und in deiner persönlichen Handschrift rechts fortgesetzt.`
          : `${mathSolverActionLabel[action]} lokal berechnet und in deiner persönlichen Handschrift darunter weitergeführt.`,
      })
    } catch (error) {
      if (runId !== mathSolverRunRef.current) return
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Der Ausdruck konnte nicht verarbeitet werden.' })
    } finally {
      if (mountedRef.current && runId === mathSolverRunRef.current) setIsMathSolving(false)
    }
  }, [bumpInkRevision, closeMathSolverSelection, mathSolverInput, mathSolverInspection.inspection, mathSolverPlacement, mathSolverSelection, mathSolverVariable, penColor, penWidth, scheduleRedraw, setDirty, settings.pressureEnabled, sourceHeight, sourceWidth, updateHistoryState])

  const toggleMathSolver = useCallback(() => {
    if (!settings.experimentalHandwritingToText) {
      setNotice({ kind: 'info', text: 'Handschrift zu Text ist experimentell und in den Einstellungen ausgeschaltet.' })
      return
    }
    if (mathSolverEnabled) commitPendingSolverTap()
    const enabled = !mathSolverEnabled
    setMathSolverEnabled(enabled)
    if (enabled) {
      setMathCorrectorEnabled(false)
      closeMathCorrectionSession()
      if (selectionPurpose === 'math-correction') clearRecognitionScope()
    } else {
      closeMathSolverSelection()
    }
    bumpRevision()
    setDirty(true)
  }, [bumpRevision, clearRecognitionScope, closeMathCorrectionSession, closeMathSolverSelection, commitPendingSolverTap, mathSolverEnabled, selectionPurpose, setDirty, settings.experimentalHandwritingToText])

  const beginMathCorrectionSelection = useCallback(() => {
    commitPendingSolverTap()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    if (mathSolverEnabled) {
      setMathSolverEnabled(false)
      bumpRevision()
      setDirty(true)
    }
    recognitionStrokesRef.current = null
    setMathCorrectorEnabled(true)
    setSelectionPurpose('math-correction')
    setSelectionMode(true)
    setSelectionRect(null)
    setRecognitionScope('selection')
    closeConversion()
    setTokens([])
    setCorrection('')
    setAutomaticResult(null)
    requestAnimationFrame(() => boardRef.current?.focus({ preventScroll: true }))
  }, [bumpRevision, closeConversion, closeMathCorrectionSession, closeMathSolverSelection, commitPendingSolverTap, mathSolverEnabled, setDirty])

  const toggleMathCorrector = useCallback(() => {
    if (!settings.experimentalHandwritingToText) {
      setNotice({ kind: 'info', text: 'Handschrift zu Text ist experimentell und in den Einstellungen ausgeschaltet.' })
      return
    }
    if (!mathCorrectorEnabled) {
      beginMathCorrectionSelection()
      return
    }
    setMathCorrectorEnabled(false)
    closeMathCorrectionSession()
    if (selectionPurpose === 'math-correction') clearRecognitionScope()
  }, [beginMathCorrectionSelection, clearRecognitionScope, closeMathCorrectionSession, mathCorrectorEnabled, selectionPurpose, settings.experimentalHandwritingToText])

  useEffect(() => {
    if (settings.experimentalHandwritingToText) return
    closeConversion()
    setMathSolverEnabled(false)
    setMathCorrectorEnabled(false)
    setSelectionMode((current) => current && selectionPurpose === 'edit' ? current : false)
    closeMathSolverSelection()
    closeMathCorrectionSession()
  }, [closeConversion, closeMathCorrectionSession, closeMathSolverSelection, selectionPurpose, settings.experimentalHandwritingToText])

  const updateMathCorrectionLine = useCallback((lineId: string, input: string) => {
    setMathCorrectionSession((current) => current ? {
      ...current,
      status: 'editing',
      result: undefined,
      lines: current.lines.map((line) => line.id === lineId ? { ...line, input, confirmed: true } : line),
    } : current)
  }, [])

  const recheckMathCorrection = useCallback(() => {
    if (!mathCorrectionSession?.lines.length) return
    const confirmedLines = mathCorrectionSession.lines.map((line) => ({ ...line, confirmed: true }))
    void verifyMathCorrectionLines(confirmedLines, mathCorrectionSession.rect)
  }, [mathCorrectionSession, verifyMathCorrectionLines])

  const changePaper = (next: PaperStyle) => {
    setPaperStyle(next)
    onPagePaperChange?.(next)
    if (!onPagePaperChange) onSettingsChange?.({ paperStyle: next })
    bumpRevision()
    setDirty(true)
  }

  const activateWriting = () => {
    restoreUnmovedSelection()
    setSelectionMode(false)
    setSelectionRect(null)
    setInkMode('writing')
    setTool('pen')
    setTapTool(null)
    setArtSymbolId(null)
    setFigureLibraryOpen(false)
    setArtPanelOpen(false)
    setGraphPanelOpen(false)
    setNotice(null)
  }

  /** Marker tool: `brush` picks the brush to start with; omitted keeps the current one (E, quick menu). */
  const activateDrawing = (brush?: ArtBrush) => {
    setTapTool(null)
    if (brush && artBrush !== brush) {
      const target = ART_BRUSHES.find((item) => item.id === brush)
      if (target) chooseArtBrush(target)
    }
    restoreUnmovedSelection()
    setSelectionMode(false)
    setSelectionRect(null)
    setInkMode('drawing')
    setTool('pen')
    setArtSymbolId(null)
    setArtPanelOpen(false)
    setFigureLibraryOpen(false)
    setGraphPanelOpen(false)
    setMathSolverEnabled(false)
    setMathCorrectorEnabled(false)
    clearRecognitionScope()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    closeConversion()
    setNotice(null)
  }

  const activateEraser = () => {
    // Every entry point (toolbar, key, quick menu) remembers what E should return to.
    eraserReturnRef.current = tool === 'pen' && inkMode === 'drawing' ? 'drawing' : tool === 'eraser' ? eraserReturnRef.current : 'writing'
    restoreUnmovedSelection()
    setSelectionMode(false)
    setSelectionRect(null)
    setTool('eraser')
    setTapTool(null)
    setFigureLibraryOpen(false)
    setArtPanelOpen(false)
    setGraphPanelOpen(false)
    setNotice(null)
  }

  /** The eraser button: a second press puts back what was in hand before (pen or brush), like E, the lasso and the fill button. */
  const toggleEraser = () => {
    if (tool !== 'eraser') activateEraser()
    else if (eraserReturnRef.current === 'drawing') activateDrawing()
    else activateWriting()
  }

  /** The lasso is the one ink selection: circle ink, then drag it, resize or mirror it at the eight grips. */
  const toggleLasso = () => {
    if (tool !== 'select') { beginInkEdit(); return }
    if (inkMode === 'drawing') activateDrawing()
    else activateWriting()
  }

  const activateLaser = () => {
    restoreUnmovedSelection()
    setSelectionMode(false)
    setSelectionRect(null)
    setTool('laser')
    setTapTool(null)
    setArtSymbolId(null)
    setArtPanelOpen(false)
    setFigureLibraryOpen(false)
    setGraphPanelOpen(false)
    setNotice(null)
  }

  /** The sheet's box as the page sees it: DOM element, on-screen size in CSS px, layout width. */
  const readSheetBox = () => {
    const canvas = canvasRef.current
    const element = (inline
      ? ((canvas?.closest('.unified-paper') as HTMLElement | null) ?? surfaceRef.current ?? (canvas?.closest('.lw-canvas-surface') as HTMLElement | null))
      : null) ?? canvas
    if (!element) return null
    const rect = element.getBoundingClientRect()
    const rotated = Math.abs(viewRotationRef.current) % 360 > 0.01
    // A rotated sheet has a larger bounding box; its own size at the current zoom is the honest measure.
    const width = rotated ? element.offsetWidth * viewZoomRef.current : rect.width
    const height = rotated ? element.offsetHeight * viewZoomRef.current : rect.height
    if (!(width > 0) || !(height > 0)) return null
    return { element, rect, width, height, rotated }
  }

  /** Fill: the area around the tap that ink fully encloses becomes one fill stroke under all ink. */
  const runFill = (point: StrokePoint, pointerId: number) => {
    const box = readSheetBox()
    if (!box) return false
    const sheet = box.rotated
      ? { left: 0, top: 0, width: box.width, height: box.height }
      : { left: box.rect.left, top: box.rect.top, width: box.rect.width, height: box.rect.height }
    const view = box.rotated ? sheet : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
    const buildBarrier = (win: FillWindow) => {
      const raster = document.createElement('canvas')
      raster.width = win.cols
      raster.height = win.rows
      const context = raster.getContext('2d', { willReadFrequently: true })
      if (!context) return new Uint8Array(win.cols * win.rows)
      const cellsWide = box.width / win.cell
      const cellsHigh = box.height / win.cell
      context.translate(-win.originX / win.cell, -win.originY / win.cell)
      const margin = 40
      for (const stroke of strokesRef.current) {
        if (stroke.brush === FILL_BRUSH || !stroke.points.length) continue
        let x0 = Infinity
        let y0 = Infinity
        let x1 = -Infinity
        let y1 = -Infinity
        for (const sample of stroke.points) {
          if (sample.x < x0) x0 = sample.x
          if (sample.x > x1) x1 = sample.x
          if (sample.y < y0) y0 = sample.y
          if (sample.y > y1) y1 = sample.y
        }
        if (
          x1 * box.width + margin < win.originX || x0 * box.width - margin > win.originX + win.cols * win.cell
          || y1 * box.height + margin < win.originY || y0 * box.height - margin > win.originY + win.rows * win.cell
        ) continue
        drawInkStroke(context, stroke, cellsWide, cellsHigh, settings.smoothing, 1, sourceWidth, box.element.offsetWidth || sourceWidth, stroke.points.length)
      }
      const pixels = context.getImageData(0, 0, win.cols, win.rows).data
      const barrier = new Uint8Array(win.cols * win.rows)
      for (let index = 0; index < barrier.length; index += 1) barrier[index] = pixels[index * 4 + 3] > FILL_RASTER_POLICY.alphaThreshold ? 1 : 0
      return barrier
    }
    const found = findFillTwoPass(sheet, view, viewZoomRef.current, { x: point.x, y: point.y }, box.width, box.height, buildBarrier)
    if (!found) return false
    const { window: win, result } = found
    if (result.kind === 'open') {
      setNotice({ kind: 'info', text: 'Diese Fläche ist nicht geschlossen.' })
      return true
    }
    if (result.kind !== 'filled') {
      setNotice({ kind: 'info', text: 'Tippe in eine geschlossene Fläche.' })
      return true
    }
    const outline = fillCellsToSheet(win, box.width, box.height, result.points)
    const drawing = inkMode === 'drawing'
    const fillStroke: InkStroke = {
      points: outline.map((sample) => ({ x: sample.x, y: sample.y, t: 0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
      baseWidth: 1,
      pressureEnabled: false,
      color: drawing ? inkColorForBrush(artBrush, penColor, artColor) : penColor,
      purpose: 'art',
      brush: FILL_BRUSH,
      colorEffect: drawing ? artEffect : 'solid',
      opacity: drawing ? artOpacity : 1,
      textureSeed: strokeTextureSeed(performance.now(), pointerId),
    }
    const snapshot = snapshotStrokes(strokesRef.current)
    clearRecognitionScope()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    strokesRef.current = insertFillStroke(strokesRef.current, fillStroke)
    pushInkUndoStep(undoRef.current, snapshot)
    endInkRedo()
    setNotice(null)
    setTokens([])
    setCorrection('')
    setAutomaticResult(null)
    bumpInkRevision({ redrawCommitted: true, updateTranscript: false })
    setDirty(true)
    updateHistoryState()
    scheduleRedraw()
    return true
  }

  /** Midpoint: first tap sets A, second tap B, then a small x marks the middle (one undo step). */
  const runMidpoint = (tap: StrokePoint, pointerId: number) => {
    const box = readSheetBox()
    if (!box) return false
    const target = snapMidpointTap(tap, strokesRef.current, midpointCentresRef.current, box.width, box.height)
    const first = midpointARef.current
    if (!first) {
      midpointARef.current = { x: target.x, y: target.y }
      setMidpointA(midpointARef.current)
      setMidpointHover({ x: target.x, y: target.y })
      return true
    }
    const centre = midpointOf(first, target)
    const seedBaseMs = performance.now()
    const marks: InkStroke[] = midpointMarkSegments(centre, box.width, box.height).map((segment, index) => ({
      points: segment.map((sample) => ({ x: sample.x, y: sample.y, t: 0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
      baseWidth: midpointMarkWidth(penWidth),
      pressureEnabled: false,
      color: penColor,
      purpose: 'art',
      brush: 'fineliner',
      colorEffect: 'solid',
      opacity: 1,
      textureSeed: strokeTextureSeed(seedBaseMs, pointerId, index * 31),
    }))
    const snapshot = snapshotStrokes(strokesRef.current)
    clearRecognitionScope()
    closeMathSolverSelection()
    closeMathCorrectionSession()
    for (const mark of marks) {
      strokesRef.current.push(mark)
      commitStrokeToCanvas(mark)
    }
    pushInkUndoStep(undoRef.current, snapshot)
    endInkRedo()
    midpointCentresRef.current = [...midpointCentresRef.current.slice(-31), centre]
    midpointARef.current = null
    setMidpointA(null)
    setMidpointHover(null)
    setTokens([])
    setCorrection('')
    setAutomaticResult(null)
    bumpInkRevision({ redrawCommitted: false, appendOnly: true, updateTranscript: false })
    setDirty(true)
    updateHistoryState()
    scheduleRedraw()
    return true
  }

  tapToolRef.current = tapTool
  tapActionRef.current = (point, pointerId) => {
    if (tapToolRef.current === 'fill') return runFill(point, pointerId)
    if (tapToolRef.current === 'midpoint') return runMidpoint(point, pointerId)
    return false
  }
  midpointHoverRef.current = (event) => {
    const first = midpointARef.current
    if (!first || tapToolRef.current !== 'midpoint') return
    const hover = pointFromEvent(event, true)
    const box = readSheetBox()
    if (!hover || !box) return
    const target = snapMidpointTap(hover, strokesRef.current, midpointCentresRef.current, box.width, box.height)
    setMidpointHover((current) => (current && current.x === target.x && current.y === target.y ? current : { x: target.x, y: target.y }))
  }

  /** Füllen: a tap mode on top of the current pen or marker. From eraser, select or laser it returns to the last ink mode. */
  const activateFill = () => {
    if (tapTool === 'fill') { setTapTool(null); return }
    restoreUnmovedSelection()
    setSelectionMode(false)
    setSelectionRect(null)
    setTool('pen')
    setArtSymbolId(null)
    setArtPanelOpen(false)
    setFigureLibraryOpen(false)
    setGraphPanelOpen(false)
    setNotice(null)
    setTapTool('fill')
  }

  const toggleMidpoint = () => {
    if (tapTool === 'midpoint') { setTapTool(null); return }
    activateFill()
    setTapTool('midpoint')
  }

  const chooseArtBrush = (brush: typeof ART_BRUSHES[number]) => {
    setArtSymbolId(null)
    artBrushWidthsRef.current = { ...artBrushWidthsRef.current, [artBrush]: artWidth }
    setArtBrush(brush.id)
    setArtWidth(artBrushWidthsRef.current[brush.id] ?? brush.defaultWidth)
  }

  const chooseArtSymbol = (symbol: ArtSymbolDefinition) => {
    setArtSymbolId(symbol.id)
    setFigureLibraryOpen(false)
    setGraphPanelOpen(false)
    setTool('pen')
    requestAnimationFrame(() => boardRef.current?.focus({ preventScroll: true }))
  }

  const selectMathFigure = (id: MathFigureId) => {
    setArtSymbolId(null)
    setTool('pen')
    setFigureLibraryOpen(true)
    setGraphPanelOpen(false)
    const nextGroup = MATH_FIGURES.find((figure) => figure.id === id)?.group ?? 'solid'
    setFigureGroup(nextGroup)
    if (id === figureId) return
    const next = defaultFigureParams(id)
    const currentGroup = MATH_FIGURES.find((figure) => figure.id === figureId)?.group
    if (currentGroup === 'solid' && nextGroup === 'solid') {
      if ('yaw' in next && typeof figureParams.yaw === 'number') next.yaw = figureParams.yaw
      if ('pitch' in next && typeof figureParams.pitch === 'number') next.pitch = figureParams.pitch
    }
    setFigureParams(clampFigureParams(id, next))
    setFigureId(id)
    requestAnimationFrame(() => boardRef.current?.focus({ preventScroll: true }))
  }

  const showFigureGroup = (group: MathFigureGroup | 'points') => {
    setFigureGroup(group)
    if (group === 'points') {
      setArtSymbolId(null)
      setGraphPanelOpen(false)
      setTool('pen')
      return
    }
    if (MATH_FIGURES.find((figure) => figure.id === figureId)?.group === group) return
    const next = MATH_FIGURES.find((figure) => figure.group === group)
    if (next) selectMathFigure(next.id)
  }

  const tapPointDot = (dot: GridDot) => {
    const next = tapDot(pointDrawing, pointPen, dot)
    setPointDrawing(next.drawing)
    setPointPen(next.pen)
  }

  const undoPointDot = () => {
    const next = undoDot(pointDrawing)
    setPointDrawing(next.drawing)
    setPointPen(next.pen)
  }

  const changePointGrid = (grid: PointGridKind, cells: number) => {
    const { drawing: next, stash } = switchPointGrid(pointDrawing, pointStashRef.current, grid, cells)
    pointStashRef.current = stash
    setPointDrawing(next)
    if (next !== pointDrawing && next.paths.length !== pointDrawing.paths.length || grid !== pointDrawing.grid) setPointPen({ lifted: true })
  }

  /** "Einfügen": the middle of the part of the page that is on screen and not under the panel. */
  const insertPointDrawingInView = () => {
    const canvas = canvasRef.current
    const origin = (inline ? (canvas?.closest('.unified-paper') as HTMLElement | null) ?? surfaceRef.current : null) ?? canvas
    const rect = origin?.getBoundingClientRect()
    if (!rect) return
    let left = Math.max(rect.left, 0)
    const right = Math.min(rect.right, window.innerWidth)
    const top = Math.max(rect.top, 0)
    const bottom = Math.min(rect.bottom, window.innerHeight)
    const panel = document.querySelector('.lw-figure-library')?.getBoundingClientRect()
    if (panel && panel.right > left && panel.right < right - 120 && panel.left <= left + 40) left = panel.right
    if (right <= left || bottom <= top) return
    const probe = {
      clientX: (left + right) / 2,
      clientY: (top + bottom) / 2,
      timeStamp: performance.now(),
      pressure: 0.5,
      tiltX: 0,
      tiltY: 0,
      pointerType: 'mouse',
      buttons: 0,
    } as unknown as PointerEvent
    const center = pointFromEvent(probe, true)
    if (center) placePointDrawingAt(center)
  }

  const toggleFigureLibrary = () => {
    setFigureLibraryOpen((open) => {
      if (open) return false
      setArtSymbolId(null)
      setArtPanelOpen(false)
      setGraphPanelOpen(false)
      setTool('pen')
      requestAnimationFrame(() => boardRef.current?.focus({ preventScroll: true }))
      return true
    })
  }

  const toggleGraphPanel = () => {
    setGraphPanelOpen((open) => {
      if (open) return false
      setFigureLibraryOpen(false)
      setArtSymbolId(null)
      setArtPanelOpen(false)
      setSelectionMode(false)
      setTool('pen')
      requestAnimationFrame(() => boardRef.current?.focus({ preventScroll: true }))
      return true
    })
  }

  const chooseSpecialInk = (effect: Exclude<InkEffect, 'solid'>) => {
    const special = SPECIAL_INKS.find(({ id }) => id === effect)
    setArtEffect(effect)
    if (special) setArtColor(special.stops[Math.floor(special.stops.length / 2)][1])
  }

  /** One Escape, one step: the panel that opened last, then the drafting tool that was used last. Pen mode stays. */
  const closeTopPanel = () => {
    if (graphPanelOpen) setGraphPanelOpen(false)
    else if (figureLibraryOpen) setFigureLibraryOpen(false)
    else if (artPanelOpen && inkMode === 'drawing' && tool === 'pen') setArtPanelOpen(false)
    else {
      const last = activeDraftingKindRef.current
      const kind = last && draftingPoseOf(last) ? last : (['ruler', 'setSquare', 'compass'] as const).find((item) => draftingPoseOf(item))
      if (!kind) return false
      setDraftingPose(kind, null)
    }
    return true
  }
  const closeTopPanelRef = useRef(closeTopPanel)
  closeTopPanelRef.current = closeTopPanel

  const handleKeyboard = (event: React.KeyboardEvent) => {
    // Duplicate, nudge, delete and the rest edit the model an export is about to put back over them.
    if (exportingCanvasRef.current || restoringCanvasRef.current) return
    const keyTarget = event.target
    if (keyTarget instanceof Element && keyTarget.closest('.lw-tth-dialog, .lw-tth-backdrop, .lw-graph-panel')) return
    if (event.key === 'Escape' && mathCorrectionSession) {
      event.preventDefault()
      closeMathCorrectionSession()
      setMathCorrectorEnabled(false)
      return
    }
    if (event.key === 'Escape' && mathSolverSelection) {
      event.preventDefault()
      closeMathSolverSelection()
      return
    }
    if (event.key === 'Escape' && (selectionMode || (selectionPurpose === 'edit' && selectionRect))) {
      event.preventDefault()
      restoreUnmovedSelection()
      if (selectionPurpose === 'math-correction') setMathCorrectorEnabled(false)
      clearRecognitionScope()
      if (tool === 'select') {
        setSelectionMode(true)
        setSelectionPurpose('edit')
      }
      return
    }
    if (event.key === 'Escape' && draftingPickRef.current) {
      event.preventDefault()
      updateDraftingPick(null)
      return
    }
    if (event.key === 'Escape' && sectionPlacing) {
      event.preventDefault()
      setSectionPlacing(null)
      return
    }
    if (event.key === 'Escape' && tapTool && activePointerRef.current === null) {
      event.preventDefault()
      setTapTool(null)
      return
    }
    if (event.key === 'Escape' && mergePicking) {
      event.preventDefault()
      setMergePicking(false)
      setMergePickIds([])
      return
    }
    if (event.key === 'Escape') {
      if (activePointerRef.current !== null || activeStrokeRef.current || lastCapturedPointerIdRef.current !== null) {
        event.preventDefault()
        forceEndActivePointer('escape')
        return
      }
      // Escape in a text field belongs to the field first (it may drop what was typed there).
      if (!event.defaultPrevented && closeTopPanel()) {
        event.preventDefault()
        return
      }
      if (viewZoomRef.current !== 1 || viewRotationRef.current !== 0 || viewPanRef.current.x !== 0 || viewPanRef.current.y !== 0) {
        // In a note this Escape also leaves pen mode, as before.
        if (!inline) event.preventDefault()
        resetView()
        return
      }
    }
    if (handleDraftingKey(event)) return
    // Sliders, colour pickers, checkboxes and buttons keep the focus after a click but take no text: the tool keys still work there.
    const typing = keyTarget instanceof HTMLElement && (keyTarget.isContentEditable || /^(TEXTAREA|SELECT)$/.test(keyTarget.tagName)
      || (keyTarget instanceof HTMLInputElement && !/^(range|color|checkbox|radio|button|submit|reset|file|image)$/.test(keyTarget.type)))
    const hasInkSelection = selectionPurpose === 'edit' && Boolean(selectionRect) && !selectionMode && selectedStrokeIndexesRef.current.length > 0
    if (!typing && hasInkSelection && !event.altKey) {
      const step = event.shiftKey ? 0.02 : 0.004
      const arrows: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
      const arrow = !(event.ctrlKey || event.metaKey) ? arrows[event.key] : undefined
      if (arrow) {
        event.preventDefault()
        nudgeSelectedInk(arrow[0], arrow[1])
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        deleteSelectedInk()
        return
      }
      if (!(event.ctrlKey || event.metaKey) && !event.shiftKey && keyOf(event).toLowerCase() === 'd') {
        event.preventDefault()
        copySelectedInk()
        return
      }
      // Ctrl+R turns the selection 90 degrees clockwise, Ctrl+Shift+R back (the window's reload key is off in the app).
      if ((event.ctrlKey || event.metaKey) && shortcutLetter(event) === 'r') {
        event.preventDefault()
        if (!event.repeat) rotateSelectedInk(event.shiftKey ? -90 : 90)
        return
      }
    }
    if (!typing && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !event.repeat) {
      const toolKey = keyOf(event).toLowerCase()
      if (toolKey === 'p') { event.preventDefault(); activateWriting(); return }
      if (toolKey === 'e') {
        event.preventDefault()
        // E again returns to whatever was in hand before (pen or brush), not always the plain pen.
        if (tool === 'eraser') { if (eraserReturnRef.current === 'drawing') activateDrawing(); else activateWriting() }
        else activateEraser()
        return
      }
      // L (lasso) and V (the old "Verschieben" key) pick the one selection tool; L again goes back to the pen.
      if (toolKey === 'l') { event.preventDefault(); toggleLasso(); return }
      if (!hasInkSelection && tool === 'pen' && (toolKey === 'c' || toolKey === 'x')) {
        event.preventDefault()
        cycleToolColor(toolKey === 'c' ? 1 : -1)
        return
      }
      if (hasInkSelection && toolKey === 'r') { event.preventDefault(); recolorSelectedInk(); return }
      if ((tool === 'pen' || tool === 'eraser') && (event.key === ',' || event.key === '.')) {
        event.preventDefault()
        stepToolWidth(event.key === '.' ? 1 : -1)
        return
      }
      if (toolKey === 'v') { event.preventDefault(); beginInkEdit(); return }
      if (toolKey === 'f' && tool !== 'laser') { event.preventDefault(); activateFill(); return }
      if (toolKey === 'h') {
        const marker = ART_BRUSHES.find((brush) => brush.id === 'marker')
        if (marker) { event.preventDefault(); activateDrawing(MARKER_BRUSH); return }
      }
      const widthPreset = tool === 'pen' && inkMode === 'writing' ? PEN_WIDTH_PRESETS[toolKey] : undefined
      if (widthPreset) {
        event.preventDefault()
        setPenWidth(widthPreset)
        onSettingsChange?.({ penWidth: widthPreset })
        return
      }
      const toolPreset = toolWidthPresets()?.[Number(toolKey) - 1]
      if (toolPreset) {
        event.preventDefault()
        setToolWidth(toolPreset)
        return
      }
    }
    if (!typing && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && keyOf(event).toLowerCase() === 'a' && tool === 'select') {
      event.preventDefault()
      selectAllInk()
      return
    }
    if (!(event.ctrlKey || event.metaKey)) {
      // Brackets typed into a field (conversion panel, math solver) are text, not a view rotation.
      if (typing) return
      if (event.key === '[') {
        event.preventDefault()
        forceEndActivePointer('view-gesture')
        rotateBy(-VIEW_ROTATE_STEP)
      } else if (event.key === ']') {
        event.preventDefault()
        forceEndActivePointer('view-gesture')
        rotateBy(VIEW_ROTATE_STEP)
      }
      return
    }
    if (event.key === '=' || event.key === '+') {
      event.preventDefault()
      forceEndActivePointer('view-gesture')
      zoomBy(zoomStepFromSpeed(readSharedZoomSpeed()))
      return
    }
    if (event.key === '-' || event.key === '_') {
      event.preventDefault()
      forceEndActivePointer('view-gesture')
      zoomBy(-zoomStepFromSpeed(readSharedZoomSpeed()))
      return
    }
    if (event.key === '0') {
      event.preventDefault()
      forceEndActivePointer('view-gesture')
      resetView()
      return
    }
    if ((keyOf(event).toLowerCase() === 'z' || keyOf(event).toLowerCase() === 'y') && typing) {
      // A text field (e.g. the handwriting correction) keeps its own undo.
      return
    }
    if (keyOf(event).toLowerCase() === 'z') {
      event.preventDefault()
      event.shiftKey ? redo() : undo()
    } else if (keyOf(event).toLowerCase() === 'y') {
      event.preventDefault()
      redo()
    } else if (keyOf(event).toLowerCase() === 's') {
      event.preventDefault()
      void saveDrawing(false)
    }
  }

  const requestTraining = () => {
    if (onOpenGlyphenWerk) onOpenGlyphenWerk()
    else fileInputRef.current?.click()
  }

  const openTextToHandwriting = () => {
    if (inkRefused(notePath)) return
    setTextToHandwritingOpen(true)
    if (resourcesRef.current) {
      setResources(resourcesRef.current)
      return
    }
    void loadRecognitionResources()
      .then((loaded) => {
        resourcesRef.current = loaded
        if (mountedRef.current) setResources(loaded)
      })
      .catch(() => {
        if (mountedRef.current) {
          setResourcesFailed(true)
          setNotice({ kind: 'error', text: 'Das persönliche Handschriftmodell konnte nicht geladen werden.' })
        }
      })
  }

  // The trained letters are read in idle time once the page is open, so the first "Text → Handschrift" already has
  // them (reading and checking every sample took seconds, with the dialog open and empty meanwhile).
  useEffect(() => {
    if (!inline) return
    let cancelled = false
    let idle = 0
    const run = () => {
      if (cancelled || resourcesRef.current) return
      // Nothing trained: nothing to wait for, and the baseline model is not worth the CPU in the background.
      void hasTrainedSamples().then((trained) => (trained ? loadRecognitionResources() : null)).then((loaded) => {
        if (!loaded) return
        if (cancelled) return
        // Only the cache: setting state would render the whole board for nothing; the open of the dialog adopts it.
        resourcesRef.current ??= loaded
      }).catch(() => undefined)
    }
    const timer = window.setTimeout(() => {
      if (typeof window.requestIdleCallback === 'function') idle = window.requestIdleCallback(run, { timeout: 6000 })
      else run()
    }, TRAINED_LETTERS_PREWARM_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (idle && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idle)
    }
  }, [closeConversion, inline])

  const graphPreview = useMemo(() => {
    try {
      const paths = functionGraphPaths(graphExpression, graphXMin, graphXMax)
      return { paths, error: '' }
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      return { paths: [] as readonly string[], error: message }
    }
  }, [graphExpression, graphXMin, graphXMax])
  const graphStamp = useMemo<FunctionGraphStamp | null>(() => {
    if (!graphPanelOpen || graphPreview.error || !graphPreview.paths.length) return null
    const expression = graphExpression.trim()
    if (!expression) return null
    return { expression, xMin: graphXMin, xMax: graphXMax, paths: graphPreview.paths }
  }, [graphExpression, graphPanelOpen, graphPreview.error, graphPreview.paths, graphXMax, graphXMin])
  graphPlaceRef.current = graphStamp
  graphPanelOpenRef.current = graphPanelOpen

  const figureCatalogPaths = useMemo(() => {
    const paths = new Map<MathFigureId, readonly string[]>()
    for (const figure of MATH_FIGURES) paths.set(figure.id, mathFigurePaths(figure.id))
    return paths
  }, [])
  const activeFigurePaths = useMemo(() => mathFigurePaths(figureId, figureParams), [figureId, figureParams])

  const rememberRecentColor = (color: string) => {
    const lower = color.toLowerCase()
    if (!colorChoices.includes(lower) && /^#[0-9a-f]{6}$/.test(lower)) {
      const next = [lower, ...recentColors.filter((entry) => entry !== lower)].slice(0, 5)
      setRecentColors(next)
      try { globalThis.localStorage?.setItem(RECENT_COLORS_KEY, JSON.stringify(next)) } catch { /* ignore */ }
    }
  }
  const rememberRecentColorRef = useRef(rememberRecentColor)
  rememberRecentColorRef.current = rememberRecentColor
  /** `remember: false` while a colour picker is still being dragged: only the committed colour joins the recent ones. */
  const choosePenColor = (color: string, remember = true) => {
    setPenColor(color)
    if (remember) rememberRecentColor(color)
    onSettingsChange?.({ penColor: color })
    if (artBrush === 'marker') setArtEffect('solid')
  }
  const stripUsesPenColor = artBrush === 'marker'
  const stripColor = stripUsesPenColor ? penColor : artColor
  const stripPalette = stripUsesPenColor ? colorChoices : artColorChoices
  const chooseStripColor = (color: string) => {
    setArtEffect('solid')
    if (stripUsesPenColor) choosePenColor(color)
    else setArtColor(color)
  }

  // The width and colour keys (and the pen buttons with the same commands) act on the tool in hand: pen, brush or eraser.
  /** Thin, medium and thick of the brush or eraser in hand; null for the writing pen (it has PEN_WIDTH_PRESETS) and other tools. */
  const toolWidthPresets = () => (tool === 'eraser'
    ? ERASER_SIZE_PRESETS
    : tool === 'pen' && inkMode === 'drawing' && !activeArtSymbol ? brushWidthPresets(activeArtBrush.defaultWidth) : null)
  const setToolWidth = (width: number) => (tool === 'eraser' ? setEraserSize(width) : setArtWidth(width))
  const stepToolWidth = (direction: 1 | -1) => {
    if (tool === 'eraser') setEraserSize((size) => stepEraserSize(size, direction))
    else if (tool === 'pen' && inkMode === 'drawing') {
      if (activeArtSymbol) setArtSymbolSize((size) => Math.max(20, Math.min(180, size + direction * 4)))
      else setArtWidth((width) => stepBrushWidth(width, direction))
    } else {
      const next = stepPenWidth(penWidth, direction)
      setPenWidth(next)
      onSettingsChange?.({ penWidth: next })
    }
  }
  const cycleToolColor = (direction: 1 | -1) => {
    if (tool === 'pen' && inkMode === 'drawing') chooseStripColor(cycleInkColor(stripPalette, stripColor, direction))
    else choosePenColor(cycleInkColor(colorChoices, penColor, direction))
  }

  // Wacom quick menu (pan button + tip): the same actions as the toolbar.
  openPenQuickMenuRef.current = (x, y, pointerId) => {
    setArtPanelOpen(false)
    setPenQuickMenu({ x, y, pointerId })
  }
  const quickMenuUsesStrip = tool === 'pen' && inkMode === 'drawing'
  const quickMenuColors = quickMenuUsesStrip && !stripUsesPenColor ? QUICK_ART_COLORS : colorChoices
  const quickMenuColor = quickMenuUsesStrip ? stripColor : penColor
  const quickMenuTools = [
    { id: 'write', label: 'Schreiben', icon: <PenLine size={18} />, active: tool === 'pen' && inkMode === 'writing' },
    { id: 'highlighter', label: 'Textmarker', icon: <Highlighter size={18} />, active: tool === 'pen' && inkMode === 'drawing' && artBrush === 'highlighter' },
    { id: 'eraser', label: 'Radierer', icon: <Eraser size={18} />, active: tool === 'eraser' },
    { id: 'select', label: 'Lasso', icon: <Lasso size={18} />, active: tool === 'select' },
    { id: 'laser', label: 'Laserpointer', icon: <Crosshair size={18} />, active: tool === 'laser' },
  ]
  const closePenQuickMenu = () => {
    setPenQuickMenu(null)
    requestAnimationFrame(() => boardRef.current?.focus({ preventScroll: true }))
  }
  const chooseQuickMenuTool = (id: string) => {
    if (id === 'write') activateWriting()
    else if (id === 'highlighter') {
      const brush = ART_BRUSHES.find((item) => item.id === 'highlighter')
      if (brush) chooseArtBrush(brush)
      activateDrawing()
      setArtPanelOpen(false)
    } else if (id === 'eraser') activateEraser()
    else if (id === 'select') beginInkEdit()
    else if (id === 'laser') activateLaser()
    closePenQuickMenu()
  }
  const chooseQuickMenuColor = (color: string) => {
    if (quickMenuUsesStrip) chooseStripColor(color)
    else {
      choosePenColor(color)
      // A colour is for writing: leave the eraser, laser or selection.
      if (tool !== 'pen') activateWriting()
    }
    closePenQuickMenu()
  }

  /**
   * The customizable pen tools (lib/toolbar/registry.ts, surface `ink`). The user's toolbar profile decides which of
   * them sit on the bar and which in the "…" menu; an item that is not shown (wrong mode) is left out of both.
   * Keyboard shortcuts are bound elsewhere in this component, so a hidden tool keeps its key.
   */
  const inkLayout = useToolbarSurface('ink')
  type InkTool = { icon: typeof Triangle; label: string; title: string; active: boolean; disabled?: boolean; toggle?: boolean; onClick: () => void }
  const inkTools: Record<string, InkTool | null> = {
    write: { icon: PenLine, label: 'Schreiben', title: 'Handschrift schreiben oder vorhandene Wörter mehrfach durchkritzeln (P)', active: tool === 'pen' && inkMode === 'writing' && !tapTool && !figureLibraryOpen && !graphPanelOpen, onClick: activateWriting },
    draw: { icon: Brush, label: 'Marker', title: 'Marker: mit dem Marker zeichnen. Weitere Pinsel im Zeichenstudio', active: tool === 'pen' && inkMode === 'drawing' && !tapTool && !figureLibraryOpen && !graphPanelOpen, onClick: () => activateDrawing(MARKER_BRUSH) },
    fill: { icon: PaintBucket, label: 'Füllen', title: 'Füllen: in eine geschlossene Fläche tippen, um sie mit dem aktuellen Stift oder Marker zu füllen (F)', active: tapTool === 'fill', onClick: activateFill },
    eraser: { icon: Eraser, label: 'Radierer', title: 'Radierer: löscht den Buchstaben, den er wirklich berührt (E)', active: tool === 'eraser', onClick: toggleEraser },
    lasso: { icon: Lasso, label: 'Lasso', title: LASSO_TITLE, active: tool === 'select', onClick: toggleLasso },
    figures: { icon: Shapes, label: 'Figuren', title: 'Figurenbibliothek: Figur wählen und auf die Seite tippen', active: figureLibraryOpen, onClick: toggleFigureLibrary },
    ruler: { icon: Ruler, label: 'Lineal', title: 'Lineal einblenden: verschieben, drehen, Länge und Breite ändern, Zentimeter oder Zoll ablesen und an beiden Kanten nachzeichnen', active: Boolean(rulerPose), onClick: () => toggleDraftingTool('ruler') },
    textToHandwriting: inkMode === 'writing' && tool === 'pen' ? { icon: Type, label: 'Text → Handschrift', title: 'Getippten Text mit deinen trainierten Buchstaben als Handschrift einfügen', active: textToHandwritingOpen, onClick: openTextToHandwriting } : null,
    setSquare: { icon: Triangle, label: 'Geodreieck', title: 'Geodreieck einblenden: Winkel messen, an drei Kanten zeichnen, Parallelen und Senkrechte am Lineal anlegen', active: Boolean(setSquarePose), onClick: () => toggleDraftingTool('setSquare') },
    compass: { icon: Compass, label: 'Zirkel', title: 'Zirkel: Nadel versetzen, Punkt am Kreis ziehen stellt den Radius, auf dem Kreis ziehen zeichnet einen Bogen, antippen einen ganzen Kreis', active: Boolean(compassPose), onClick: () => toggleDraftingTool('compass') },
    graph: { icon: ChartSpline, label: 'Funktionsgraph einfügen', title: 'Funktionsgraph einfügen: Formel wählen und auf die Seite tippen', active: graphPanelOpen, onClick: toggleGraphPanel },
    midpoint: { icon: Diameter, label: 'Mittelpunkt', title: 'Mittelpunkt: zwei Punkte antippen, die Mitte wird markiert', active: tapTool === 'midpoint', onClick: toggleMidpoint },
    constructionMode: { icon: PencilRuler, label: 'Konstruktionsmodus', title: 'Konstruktionsmodus: Alles, was du mit dem Stift zeichnest, wird in der Konstruktionsfarbe gezeichnet', active: draftingSettings.constructionMode, toggle: true, onClick: () => updateDraftingSettings({ constructionMode: !draftingSettings.constructionMode }) },
    constructionLayers: { icon: Layers, label: 'Konstruktionsebenen', title: 'Konstruktionsebenen: mehrere Ebenen für Hilfslinien anlegen, ein- und ausblenden, sperren und färben', active: layersPanelOpen, onClick: () => setLayersPanelOpen((open) => !open) },
    constructionVisible: { icon: draftingSettings.showConstruction ? Eye : EyeOff, label: 'Konstruktion anzeigen', title: 'Konstruktionslinien ein- oder ausblenden (nur die Ansicht: nichts wird gelöscht; Exporte folgen der Einstellung)', active: draftingSettings.showConstruction, toggle: true, onClick: () => updateDraftingSettings({ showConstruction: !draftingSettings.showConstruction }) },
    laser: { icon: Crosshair, label: 'Laserpointer', title: 'Laserpointer: zeigt einen Punkt, ohne zu schreiben', active: tool === 'laser', onClick: activateLaser },
    mathSolver: inkMode === 'writing' && tool === 'pen' && settings.experimentalHandwritingToText ? { icon: Calculator, label: 'Mathe-Löser', title: 'Mathematik-Löser ein- oder ausschalten; danach einen Ausdruck doppeltippen', active: mathSolverEnabled, onClick: toggleMathSolver } : null,
    mathChecker: inkMode === 'writing' && tool === 'pen' && settings.experimentalHandwritingToText ? { icon: ListChecks, label: 'Mathe-Korrigierer', title: 'Rechenweg auswählen und den ersten falschen Schritt markieren', active: mathCorrectorEnabled, onClick: toggleMathCorrector } : null,
    convertArea: inline && settings.experimentalHandwritingToText && inkMode === 'writing' ? { icon: ScanSearch, label: 'Bereich konvertieren', title: 'Einen frei gewählten Bereich von Handschrift in Text oder Mathematik konvertieren', active: selectionMode && selectionPurpose === 'conversion', disabled: !handwritingCount || isRecognizing, onClick: beginSelectionRecognition } : null,
    convertPage: inline && settings.experimentalHandwritingToText && inkMode === 'writing' ? { icon: isRecognizing ? LoaderCircle : Sparkles, label: 'Seite konvertieren', title: isRecognizing ? 'Konvertierung abbrechen' : 'Die gesamte Handschrift-Seite konvertieren', active: isRecognizing, disabled: !handwritingCount, onClick: isRecognizing ? cancelRecognition : recognizePage } : null,
    penOnly: {
      icon: Hand,
      label: 'Nur Stift (Finger verschiebt das Blatt)',
      title: settings.penOnly
        ? 'Nur Stift: Der Stift schreibt, ein Finger verschiebt das Blatt. Klicken zum Ausschalten.'
        : 'Nur Stift: nur der Grafikstift schreibt. Ein Finger verschiebt dann das Blatt (empfohlen unter Windows).',
      active: Boolean(settings.penOnly),
      toggle: true,
      onClick: () => onSettingsChange?.({ penOnly: !settings.penOnly }),
    },
  }
  const barInkTools = inkLayout.bar.flatMap((id) => (inkTools[id] ? [[id, inkTools[id]!] as const] : []))
  const moreInkTools = inkLayout.more.flatMap((id) => (inkTools[id] ? [[id, inkTools[id]!] as const] : []))
  // Commands a pen button, tablet key, ring or dial can run (lib/penActions.ts). Rebuilt every render so each call sees
  // the current tool state; the registered wrappers below stay the same.
  penCommandsRef.current = {
    'tool.pen': activateWriting,
    'tool.marker': () => activateDrawing(MARKER_BRUSH),
    'tool.eraser': toggleEraser,
    'tool.lasso': toggleLasso,
    'tool.ruler': () => toggleDraftingTool('ruler'),
    'tool.setSquare': () => toggleDraftingTool('setSquare'),
    'tool.compass': () => toggleDraftingTool('compass'),
    'tool.fill': activateFill,
    'tool.midpoint': toggleMidpoint,
    'tool.laser': activateLaser,
    'tool.figures': toggleFigureLibrary,
    'tool.graph': toggleGraphPanel,
    'edit.undo': () => undoNowRef.current(),
    'edit.redo': () => redoNowRef.current(),
    'view.zoomIn': () => zoomBy(zoomStepFromSpeed(readSharedZoomSpeed())),
    'view.zoomOut': () => zoomBy(-zoomStepFromSpeed(readSharedZoomSpeed())),
    'view.fit': resetView,
    'view.panMode': () => { stickyPanRef.current = !stickyPanRef.current; setNotice({ kind: 'info', text: stickyPanRef.current ? 'Schwenkmodus an: der Stift verschiebt das Blatt.' : 'Schwenkmodus aus.' }) },
    'view.rotateCw': () => rotateBy(VIEW_ROTATE_STEP),
    'view.rotateCcw': () => rotateBy(-VIEW_ROTATE_STEP),
    'color.next': () => cycleToolColor(1),
    'color.prev': () => cycleToolColor(-1),
    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((slot) => [`color.slot${slot}`, () => { const color = colorChoices[slot - 1]; if (color) choosePenColor(color) }])),
    'width.cycle': () => {
      const own = toolWidthPresets()
      if (own) {
        const current = tool === 'eraser' ? eraserSize : artWidth
        setToolWidth(own.find((width) => width > current + 1e-6) ?? own[0])
        return
      }
      const presets = Object.values(PEN_WIDTH_PRESETS)
      const next = presets.find((width) => width > penWidth + 1e-6) ?? presets[0]
      setPenWidth(next)
      onSettingsChange?.({ penWidth: next })
    },
    'width.thicker': () => stepToolWidth(1),
    'width.thinner': () => stepToolWidth(-1),
    'page.next': () => scrollSheetByPage(1),
    'page.prev': () => scrollSheetByPage(-1),
  }
  const scrollSheetByPage = (direction: 1 | -1) => {
    let node: HTMLElement | null = boardRef.current
    while (node && !(node.scrollHeight > node.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(node).overflowY))) node = node.parentElement
    const scroller = node ?? document.scrollingElement
    scroller?.scrollBy({ top: direction * Math.max(200, (scroller as HTMLElement).clientHeight * 0.9), behavior: 'smooth' })
  }

  /** One row of the "…" overflow menu: rare tools that no longer fit the docked bar. */
  const inkMoreRow = (Icon: typeof Triangle, label: string, title: string, active: boolean, onClick: () => void, disabled = false, opts: { kbd?: string; toggle?: boolean } = {}) => (
    <button
      type="button"
      role={opts.toggle ? 'menuitemcheckbox' : 'menuitem'}
      className={`ftb-row${active && !opts.toggle ? ' is-active' : ''}`}
      data-menu-close
      aria-pressed={opts.toggle ? undefined : active}
      aria-checked={opts.toggle ? active : undefined}
      aria-label={label}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon aria-hidden="true" size={15} strokeWidth={2} />
      <span>{label}</span>
      {opts.kbd ? <kbd>{opts.kbd}</kbd> : null}
      {opts.toggle ? <i className={`ftb-switch${active ? ' is-on' : ''}`} aria-hidden="true" /> : null}
    </button>
  )

  /** Compact size chip (dot + number); its popover holds the slider, optional presets and an optional colour palette. */
  const sizeChip = (label: string, title: string, value: number, min: number, max: number, step: number, onChange: (value: number) => void, text: string, dot: number, extras?: { presets?: number[]; palette?: ReactNode; pen?: boolean }) => {
    // A pen width is stored as before; the person sees and picks the shown number (penWidthScale.ts).
    const shownScale = Boolean(extras?.pen)
    const sliderMin = shownScale ? penWidthShown(min) : min
    const sliderMax = shownScale ? penWidthShown(max) : max
    const sliderValue = shownScale ? penWidthShown(value) : value
    const pick = (picked: number) => onChange(shownScale ? penWidthStored(picked) : picked)
    return (
    <ToolbarMenu
      className="lw-size-chip"
      label={label}
      panelLabel={label}
      isolate
      icon={<>
        <span className="lw-size-dotbox" aria-hidden="true"><i className="lw-size-dot" style={{ width: dot, height: dot }} /></span>
        <span>{text}</span>
      </>}
    >
      <div className="lw-size-pop" title={title}>
        <span className="ftb-label">{label}</span>
        <label className="lw-size-slider">
          <i className="lw-size-dot is-min" aria-hidden="true" />
          <input type="range" min={sliderMin} max={sliderMax} step={shownScale ? 0.1 : step} aria-label={label} value={sliderValue} onChange={(event) => pick(Number(event.target.value))} />
          <i className="lw-size-dot is-max" aria-hidden="true" />
        </label>
        {extras?.presets && (
          <div className="lw-size-presets" role="group" aria-label={label}>
            {extras.presets.map((preset) => (
              <button key={preset} type="button" className={Math.abs(preset - value) < 0.01 ? 'is-active' : ''} aria-pressed={Math.abs(preset - value) < 0.01} onClick={() => onChange(preset)}>
                <i className="lw-size-dot" aria-hidden="true" style={{ width: Math.max(3, Math.min(12, preset)), height: Math.max(3, Math.min(12, preset)) }} />
                {shownScale ? formatPenWidth(preset) : preset}
              </button>
            ))}
          </div>
        )}
        {extras?.palette}
      </div>
    </ToolbarMenu>
    )
  }

  const mergeActions = (labeled: boolean) => (
    sectionsEnabled && inkMode === 'writing' && sections.length > 1 ? <>
      <button
        type="button"
        className={`lw-draw-subtle ${mergePicking ? 'is-active' : ''}`}
        aria-pressed={mergePicking}
        title="Abschnitte antippen · der oberste bleibt und deckt die anderen ab"
        onClick={() => {
          if (mergePicking) {
            setMergePicking(false)
            setMergePickIds([])
            return
          }
          setSectionPlacing(null)
          setMergePicking(true)
        }}
      >
        <ListChecks size={14} /> {labeled ? <span className="lw-tool-label">Zusammenführen</span> : 'Zusammenführen'}
      </button>
      {mergePlan && <button
        type="button"
        className="lw-draw-subtle"
        title="Die ausgewählten Abschnitte im obersten zusammenführen · die Schrift bleibt, wo sie ist"
        onClick={commitMerge}
      >
        <Check size={14} /> {labeled ? <span className="lw-tool-label">Im obersten zusammenführen</span> : 'Im obersten zusammenführen'}
      </button>}
    </> : null
  )

  const sectionTitleField = (section: InkSection<InkStroke>, isSub: boolean) => {
    const handwritten = titledSectionIds.has(section.id)
    const typed = section.title.trim().length > 0
    return (
      <input
        className={`lw-ink-section-title${isSub ? ' is-subsection' : ''}`}
        value={section.title}
        placeholder={handwritten || typed ? '' : 'Titel'}
        aria-label="Titel"
        maxLength={SECTION_TITLE_MAX}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => sectionActions.current.setSectionTitle(section.id, event.target.value)}
        onBlur={(event) => sectionActions.current.setSectionTitle(section.id, event.target.value.trim())}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Enter' || event.key === 'Escape') {
            event.preventDefault()
            event.currentTarget.blur()
          }
        }}
        onPointerDown={(event) => {
          // Pen mode: the pen and a finger keep writing or panning. A mouse click types.
          if (inputActive && forwardSectionTitlePointer(event)) return
          event.stopPropagation()
        }}
      />
    )
  }

  // One pair for the band (pen mode) and the paper portal (keyboard mode).
  // The drag only stores the shared edges. Ink and the note stay where they are.
  const sectionWidthHandles = (section: InkSection<InkStroke>, isSub: boolean, bandLeft: number, bandRight: number) => (
    <>
      <div
        className="lw-ink-section-control lw-ink-section-width is-left"
        data-edge="left"
        role="slider"
        aria-valuemin={0}
        aria-valuemax={Math.round((bandRight - SUBSECTION_WIDTH_MIN) * 100)}
        aria-valuenow={Math.round(bandLeft * 100)}
        aria-label={isSub ? 'Breite des Unterabschnitts' : 'Breite des Abschnitts'}
        title="Breite ziehen · die Schrift bleibt, wo sie ist"
        tabIndex={0}
        onPointerDown={(event) => sectionActions.current.beginSubsectionWidthDrag(section.id, event)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          event.stopPropagation()
          if (sectionActions.current.setSubsectionLeft(section.id, bandLeft + (event.key === 'ArrowLeft' ? -0.02 : 0.02))) {
            sectionActions.current.setDirty(true)
            sectionActions.current.bumpRevision()
          }
        }}
      />
      <div
        className="lw-ink-section-control lw-ink-section-width"
        role="slider"
        aria-valuemin={Math.round((bandLeft + SUBSECTION_WIDTH_MIN) * 100)}
        aria-valuemax={100}
        aria-valuenow={Math.round(bandRight * 100)}
        aria-label={isSub ? 'Breite des Unterabschnitts' : 'Breite des Abschnitts'}
        title="Breite ziehen · die Schrift bleibt, wo sie ist"
        tabIndex={0}
        onPointerDown={(event) => sectionActions.current.beginSubsectionWidthDrag(section.id, event)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          event.stopPropagation()
          if (sectionActions.current.setSubsectionWidth(section.id, bandRight + (event.key === 'ArrowLeft' ? -0.02 : 0.02))) {
            sectionActions.current.setDirty(true)
            sectionActions.current.bumpRevision()
          }
        }}
      />
    </>
  )

  // The fold arrow, shared by the band (pen mode) and the paper portal (keyboard mode, where the board is inert).
  // A pointer press does not take the focus (or start a selection) away from the text: the caret stays where it is.
  // Enter and Space work on it as on any button, in both places.
  const sectionToggleButton = (section: InkSection<InkStroke>, noun: string) => (
    <button
      type="button"
      className="lw-ink-section-control lw-ink-section-toggle"
      aria-expanded={!section.collapsed}
      aria-label={section.collapsed ? `${noun} ausklappen` : `${noun} einklappen`}
      title={section.collapsed ? `${noun} ausklappen` : `${noun} einklappen`}
      onClick={() => sectionActions.current.toggleSection(section.id)}
      onMouseDown={(event) => event.preventDefault()}
    >
      {section.collapsed ? <ChevronRight size={18} /> : <ChevronDown size={18} />}
    </button>
  )

  // The move grip, shared by the band (pen mode) and the paper portal (keyboard mode).
  const sectionMoveHandle = (section: InkSection<InkStroke>, isSub: boolean) => (
    <button
      type="button"
      className="lw-ink-section-control lw-ink-section-move"
      aria-label={isSub ? 'Unterabschnitt verschieben' : 'Abschnitt verschieben'}
      title="Nach oben oder unten ziehen · Pfeiltasten tauschen die Reihenfolge, Alt+Pfeil hoch rückt nach oben"
      onPointerDown={(event) => sectionActions.current.beginSectionReorderDrag(section.id, event)}
      onKeyDown={(event) => {
        const actions = sectionActions.current
        if ((event.ctrlKey || event.metaKey) && !event.altKey && /^[zy]$/i.test(event.key)) {
          const redo = keyOf(event).toLowerCase() === 'y' || event.shiftKey
          if (actions.undoBodyResize(redo)) { event.preventDefault(); event.stopPropagation() }
          return
        }
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        event.preventDefault()
        event.stopPropagation()
        if (event.altKey) {
          if (event.key === 'ArrowUp') actions.raiseSection(section.id, event.shiftKey ? -192 : -48)
          return
        }
        const layout = sectionMoveLayout(strokesRef.current, sectionsRef.current, section.id, sheetPx())
        if (!layout) return
        const toIndex = layout.fromIndex + (event.key === 'ArrowUp' ? -1 : 1)
        if (toIndex >= 0 && toIndex < layout.spans.length) actions.moveSectionTo(section.id, toIndex)
      }}
    >
      <GripVertical size={14} />
    </button>
  )

  // The bottom edge of a section body. Pen mode and keyboard mode share it: the
  // drag moves the next header and what lies below it, never the ink above.
  const sectionHeightHandle = (section: InkSection<InkStroke>, bandLeft: number, bandRight: number) => {
    const nextTop = section.collapsed ? null : nextSectionTop(sections, section)
    if (nextTop === null) return null
    const bodyPx = Math.round((nextTop - section.bodyTop.y) * sourceHeightRef.current)
    const key = (event: ReactKeyboardEvent<HTMLElement>) => {
      const actions = sectionActions.current
      if ((event.ctrlKey || event.metaKey) && !event.altKey && /^[zy]$/i.test(event.key)) {
        const redo = keyOf(event).toLowerCase() === 'y' || event.shiftKey
        if (actions.undoBodyResize(redo)) { event.preventDefault(); event.stopPropagation() }
        return
      }
      if (!event.altKey || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
      event.preventDefault()
      event.stopPropagation()
      actions.resizeSectionBody(section.id, (event.key === 'ArrowDown' ? 1 : -1) * (event.shiftKey ? 192 : 48))
    }
    return (
      <div className="lw-ink-section-height-slot" style={{ top: `${nextTop * 100}%`, left: `${bandLeft * 100}%`, width: `${(bandRight - bandLeft) * 100}%` }}>
        <div
          className="lw-ink-section-control lw-ink-section-height"
          role="slider"
          aria-orientation="vertical"
          aria-valuemin={0}
          aria-valuenow={bodyPx}
          aria-label={section.parentId !== null ? 'Höhe des Unterabschnitts' : 'Höhe des Abschnitts'}
          title="Höhe ziehen oder Alt+Pfeil · die Schrift bleibt, wo sie ist"
          tabIndex={0}
          onPointerDown={(event) => sectionActions.current.beginBodyResizeDrag(section.id, event)}
          onKeyDown={key}
        />
      </div>
    )
  }

  // The bands do not follow the zoom. A zoom's settle renders the board
  // (toolbar, percentage), and re-rendering every header with its icons,
  // input and handles made that render about ten times longer on a note with
  // many sections. They are built again only when the sections or what they
  // show change. Their handlers call the current callbacks through a ref.
  const sectionBandsKey = sectionBandsSignature(sections)
  const sectionBands = useMemo(() => (
    (sections.length > 0 || sectionPlacing) && <div className="lw-ink-sections" aria-label="Abschnitte">
      {sections.map((section) => {
        const isSub = section.parentId !== null
        const bandRight = clampSectionWidth(section.width)
        const bandLeft = clampSectionLeft(section.left, bandRight)
        const bodyEnd = section.collapsed ? section.bodyTop.y : (nextSectionTop(sections, section) ?? 1)
        const hiddenCount = section.hidden
          ? section.hidden.strokes.length + section.hidden.sections.reduce((sum, child) => sum + (child.hidden?.strokes.length ?? 0), 0)
          : 0
        const noun = isSub ? 'Unterabschnitt' : 'Abschnitt'
        const mergeIncluded = mergePicking && (section.id === mergeKeeperId || mergePickIds.includes(section.id) || Boolean(mergePlan?.removeIds.includes(section.id)))
        return (
          <Fragment key={section.id}>
            <div
              className={`lw-ink-section-header${isSub ? ' is-subsection' : ''}${section.collapsed ? ' is-collapsed' : ''}${mergePicking ? ' is-merge-armed' : ''}${mergeIncluded ? (section.id === mergeKeeperId ? ' is-merge-keeper' : ' is-merge-picked') : ''}`}
              onClick={mergePicking ? (event) => {
                const target = event.target
                if (!(target instanceof Element) || target.closest('.lw-ink-section-control, .lw-ink-section-title')) return
                sectionActions.current.toggleMergePick(section.id)
              } : undefined}
              style={{
                top: `${section.top.y * 100}%`,
                height: `${(section.bodyTop.y - section.top.y) * 100}%`,
                left: `${bandLeft * 100}%`,
                width: `${(bandRight - bandLeft) * 100}%`,
                right: 'auto',
              }}
            >
              {!(inline && !inputActive) && sectionToggleButton(section, noun)}
              {!(inline && !inputActive) && sectionMoveHandle(section, isSub)}
              {!(inline && !inputActive) && sectionTitleField(section, isSub)}
              {section.collapsed && <span className="lw-ink-section-badge" title={`${hiddenCount} Striche`}>Eingeklappt</span>}
              <button
                type="button"
                className="lw-ink-section-control lw-ink-section-remove"
                aria-label={`${noun} auflösen`}
                title={`${noun} auflösen · die Tinte bleibt auf der Seite`}
                onClick={() => sectionActions.current.removeSection(section.id)}
              >
                <X size={13} />
              </button>
              {mergePicking && <button
                type="button"
                className="lw-ink-section-control lw-ink-section-pick"
                aria-pressed={mergeIncluded}
                aria-label="Abschnitt zum Zusammenführen auswählen"
                title="Abschnitte antippen · der oberste bleibt und deckt die anderen ab"
                onClick={(event) => {
                  event.stopPropagation()
                  sectionActions.current.toggleMergePick(section.id)
                }}
              >
                {mergeIncluded ? <Check size={13} /> : null}
              </button>}
              {!(inline && !inputActive) && sectionWidthHandles(section, isSub, bandLeft, bandRight)}
            </div>
            {!(inline && !inputActive) && sectionHeightHandle(section, bandLeft, bandRight)}
            {!section.collapsed && bodyEnd > section.bodyTop.y && <div
              className={`lw-ink-section-rail${isSub ? ' is-subsection' : ''}`}
              style={{ top: `${section.bodyTop.y * 100}%`, height: `${(bodyEnd - section.bodyTop.y) * 100}%`, left: `calc(${bandLeft * 100}% + ${isSub ? 40 : 28}px)` }}
            />}
            {!section.collapsed && bodyEnd > section.bodyTop.y && bandLeft > 0 && <div
              className="lw-ink-section-edge"
              style={{
                top: `${section.bodyTop.y * 100}%`,
                height: `${(bodyEnd - section.bodyTop.y) * 100}%`,
                left: `${bandLeft * 100}%`,
              }}
            />}
            {!section.collapsed && bodyEnd > section.bodyTop.y && <div
              className="lw-ink-section-edge"
              style={{
                top: `${section.bodyTop.y * 100}%`,
                height: `${(bodyEnd - section.bodyTop.y) * 100}%`,
                left: `${bandRight * 100}%`,
              }}
            />}
          </Fragment>
        )
      })}
      {sectionPlacing && <div ref={sectionGuideRef} className="lw-ink-section-guide" style={{ top: '-9999px', opacity: 0 }}><span>{sectionPlacing === 'subsection' ? 'Neuer Unterabschnitt' : 'Neuer Abschnitt'}</span></div>}
      {sectionResizeY !== null && <div className="lw-ink-section-guide is-drop" style={{ top: `${sectionResizeY * 100}%`, opacity: 1 }}><span>Neue Höhe</span></div>}
      {sectionDropY !== null && <div className="lw-ink-section-guide is-drop" style={{ top: `${sectionDropY * 100}%`, opacity: 1 }}><span>Neue Position</span></div>}
    </div>
  // sectionBandsKey stands for `sections`, also when their edges were moved in place.
  ), [sectionBandsKey, sectionPlacing, sectionDropY, sectionResizeY, mergePicking, mergePickIds, mergePlan, mergeKeeperId, inline, inputActive, titledSectionIds])
  const sectionTitleBands = useMemo(() => (
    inline && !inputActive && sectionTitleHost ? createPortal(
      <div className="lw-ink-section-titles">
        {sections.map((section) => {
          const bandRight = clampSectionWidth(section.width)
          const bandLeft = clampSectionLeft(section.left, bandRight)
          const mergeIncluded = mergePicking && (section.id === mergeKeeperId || mergePickIds.includes(section.id) || Boolean(mergePlan?.removeIds.includes(section.id)))
          const bandStyle = {
            top: `${section.top.y * 100}%`,
            height: `${Math.max(0, section.bodyTop.y - section.top.y) * 100}%`,
            left: `${bandLeft * 100}%`,
            width: `${(bandRight - bandLeft) * 100}%`,
          }
          return (
            <Fragment key={section.id}>
              <div
                className={`lw-ink-section-title-slot${mergeIncluded ? (section.id === mergeKeeperId ? ' is-merge-keeper' : ' is-merge-picked') : ''}`}
                style={bandStyle}
              >
                {sectionToggleButton(section, section.parentId !== null ? 'Unterabschnitt' : 'Abschnitt')}
                {sectionMoveHandle(section, section.parentId !== null)}
                {sectionTitleField(section, section.parentId !== null)}
                {mergePicking && <button
                  type="button"
                  className="lw-ink-section-merge-key"
                  aria-pressed={mergeIncluded}
                  aria-label="Abschnitt zum Zusammenführen auswählen"
                  title="Abschnitte antippen · der oberste bleibt und deckt die anderen ab"
                  onClick={() => sectionActions.current.toggleMergePick(section.id)}
                >
                  {mergeIncluded ? <Check size={14} /> : null}
                </button>}
              </div>
              <div className="lw-ink-section-width-slot" style={bandStyle}>
                {sectionWidthHandles(section, section.parentId !== null, bandLeft, bandRight)}
              </div>
              {sectionHeightHandle(section, bandLeft, bandRight)}
            </Fragment>
          )
        })}
      </div>,
      sectionTitleHost,
    ) : null
  // sectionBandsKey stands for `sections`, also when their edges were moved in place.
  ), [sectionBandsKey, sectionTitleHost, mergePicking, mergePickIds, mergePlan, mergeKeeperId, inline, inputActive, titledSectionIds])

  /** The lasso holds ink: the bar of the selection is shown. */
  const inkSelected = tool === 'select' && selectionPurpose === 'edit' && !selectionMode && Boolean(selectionRect)
  const paintToolClass = selectionMode
    ? 'tool-select'
    : tool === 'pen' && inkMode === 'drawing'
      ? (activeArtSymbol ? 'tool-stamp' : 'tool-art')
      : `tool-${tool}`

  return (
    <section
      ref={boardRef as React.RefObject<HTMLElement>}
      className={`lw-drawing-board ${inline ? 'is-inline' : ''} ${draftingPick ? 'is-picking-points' : ''} ${inputActive ? INLINE_INK_ACTIVE_CLASS : ''} ${inkMode === 'drawing' ? 'is-art-mode' : 'is-writing-mode'} ${className}`}
      tabIndex={inputActive ? 0 : -1}
      inert={overlayInert(inline, inputActive) || undefined}
      aria-hidden={overlayInert(inline, inputActive) || undefined}
      onKeyDown={handleKeyboard}
      onCopy={(event) => copyInkToClipboard(event, false)}
      onCut={(event) => copyInkToClipboard(event, true)}
      onPaste={pasteInkFromClipboard}
      onWheel={handleWheel}
      onPointerDown={inline && overlayHitEnabled(inputActive) ? handlePointerDown : undefined}
      onPointerMove={inline && overlayHitEnabled(inputActive) ? handlePointerMove : undefined}
      onPointerUp={inline && overlayHitEnabled(inputActive) ? finishPointer : undefined}
      onPointerCancel={inline && overlayHitEnabled(inputActive) ? finishPointer : undefined}
      onLostPointerCapture={inline && overlayHitEnabled(inputActive) ? finishPointer : undefined}
    >
      <style>{drawingBoardStyles}</style>
      {draftingPick && (
        <div className={`lw-drafting-pick-hint ${draftingPick.tooClose ? 'is-warn' : ''}`} role="status">
          <span>{draftingPick.tooClose ? 'Zweiter Punkt liegt zu nah am ersten · anderen Punkt antippen' : draftingPick.points.length === 0 ? 'Ersten Punkt antippen' : 'Zweiten Punkt antippen'}</span>
          <span>· Esc bricht ab</span>
        </div>
      )}
      {livePaper && livePeople.some((person) => person.pen) && createPortal(
        <div className="live-pen-layer" aria-hidden="true">
          {livePeople.filter((person) => person.pen).map((person) => (
            <div key={person.id} className="live-pen" style={{ left: `${person.pen!.x * 100}%`, top: `${person.pen!.y * 100}%`, ['--live-color' as string]: person.color }}>
              <span data-i18n-ignore="">{person.name}</span>
            </div>
          ))}
        </div>,
        livePaper,
      )}
      <header className="lw-draw-header">
        <div className="lw-draw-title">
          <span className="lw-draw-title-icon">{inkMode === 'drawing' ? <Paintbrush size={18} /> : <PenLine size={18} />}</span>
          <span>
            <strong>{title}</strong>
            <small>{isSaving ? 'Speichert Seite und Suchindex …' : isDirty ? 'Wird automatisch gespeichert' : inkMode === 'drawing' ? artCount ? 'Zeichnung gespeichert · getrennt von Handschrift' : 'Zeichenmodus bereit' : inkCount ? 'Gespeichert · unsichtbar durchsuchbar' : 'Neue Handschrift-Seite'}</small>
          </span>
        </div>
        <div className="lw-draw-header-actions">
          <button type="button" className="lw-draw-subtle" onClick={() => void saveDrawing(false)} disabled={!inkCount || isSaving}>
            {isSaving ? <LoaderCircle className="lw-spin" size={15} /> : <Save size={15} />}
              Seite speichern
          </button>
          {onClose && <button type="button" className="lw-draw-icon" aria-label="Zeichenbereich schließen" onClick={onClose}><X size={18} /></button>}
        </div>
      </header>

      {(() => {
        const toolbar = (
      <div
        ref={wheelScrollsSideways}
        className={`lw-draw-toolbar ${inline ? 'is-docked-chrome' : ''} ${inline && inputActive ? 'is-visible' : ''}`}
        aria-label="Zeichenwerkzeuge"
        data-fanotes-drawing-chrome={inline ? 'toolbar' : undefined}
      >
        {barInkTools.length > 0 && <div className="lw-draw-toolgroup lw-segmented lw-main-tools">
          {barInkTools.map(([id, entry]) => {
            const Icon = entry.icon
            return (
              <button key={id} type="button" className={entry.active ? 'is-active' : ''} aria-pressed={entry.active} title={entry.title} aria-label={entry.label} data-ink-tool={id} disabled={entry.disabled} onClick={entry.onClick} onContextMenu={id === 'constructionMode' ? (event) => { event.preventDefault(); setLayersPanelOpen(true) } : undefined}>
                <Icon size={16} /> <span className="lw-tool-label">{entry.label}</span>
              </button>
            )
          })}
        </div>}

        {(tool === 'pen' || tool === 'eraser' || tool === 'laser' || inkSelected) && <i className="ftb-sep" aria-hidden="true" />}
        {tool === 'pen' && inkMode === 'writing' ? (
          <div className="lw-pen-strip" data-ink-surface="pen-strip" aria-label="Stift">
          <div className="lw-draw-toolgroup lw-colors" aria-label="Stiftfarbe">
            {colorChoices.map((color) => (
              <button
                key={color}
                type="button"
                className={penColor.toLowerCase() === color ? 'is-active' : ''}
                aria-label={`Farbe ${color}`}
                aria-pressed={penColor.toLowerCase() === color}
                style={{ '--ink-color': color } as React.CSSProperties}
                onClick={() => choosePenColor(color)}
              />
            ))}
          </div>
          {sizeChip(
            'Strichbreite',
            'Stiftbreite (Tasten 1, 2, 3 für dünn, mittel, dick; , und . feiner und breiter; C und X wechseln die Farbe)',
            penWidth, PEN_WIDTH_MIN, PEN_WIDTH_MAX, PEN_WIDTH_FINE_STEP,
            (value) => { setPenWidth(value); onSettingsChange?.({ penWidth: value }) },
            formatPenWidth(penWidth),
            Math.max(3, Math.min(12, penWidth)),
            {
              pen: true,
              presets: [0.1, 1, 2, 3.5, 5, 8],
              palette: (
                <div className="lw-size-palette" role="group" aria-label="Stiftfarbe">
                  <span className="ftb-label">Farbe</span>
                  <div className="lw-colors">
                    {colorChoices.map((color) => (
                      <button
                        key={color}
                        type="button"
                        className={penColor.toLowerCase() === color ? 'is-active' : ''}
                        aria-label={`Farbe ${color}`}
                        aria-pressed={penColor.toLowerCase() === color}
                        style={{ '--ink-color': color } as React.CSSProperties}
                        onClick={() => choosePenColor(color)}
                      />
                    ))}
                    {recentColors.map((color) => (
            <button
              key={`recent-${color}`}
              type="button"
              className={penColor.toLowerCase() === color ? 'is-active' : ''}
              aria-label={`Zuletzt benutzte Farbe ${color}`}
              aria-pressed={penColor.toLowerCase() === color}
              title="Zuletzt benutzte Farbe"
              style={{ '--ink-color': color } as React.CSSProperties}
              onClick={() => choosePenColor(color)}
            />
          ))}
          <label className="lw-color-custom" title="Eigene Farbe">
            <input
              type="color"
              value={penColor}
              onChange={(event) => choosePenColor(event.target.value, false)}
              ref={(element) => {
                // The native change event fires once, when the picker is closed or the colour is committed.
                if (!element || element.dataset.recentBound) return
                element.dataset.recentBound = '1'
                element.addEventListener('change', () => rememberRecentColorRef.current(element.value))
              }}
            />
            <span style={{ background: penColor }} />
          </label>
                  </div>
                </div>
              ),
            },
          )}
          </div>
        ) : tool === 'pen' ? (
          <div className="lw-pen-strip" data-ink-surface="pen-strip" data-ink-brush={artBrush} aria-label={activeArtBrush.label}>
            <div className="lw-colors" aria-label="Zeichenfarbe">
              {stripPalette.map((color) => (
                <button
                  type="button"
                  key={color}
                  className={artEffect === 'solid' && stripColor.toLowerCase() === color.toLowerCase() ? 'is-active' : ''}
                  aria-label={`Zeichenfarbe ${color}`}
                  aria-pressed={artEffect === 'solid' && stripColor.toLowerCase() === color.toLowerCase()}
                  style={{ '--ink-color': color } as React.CSSProperties}
                  onClick={() => chooseStripColor(color)}
                />
              ))}
              <label className="lw-color-custom" title="Eigene Zeichenfarbe">
                <input type="color" value={stripColor} onChange={(event) => chooseStripColor(event.target.value)} />
                <span style={{ background: stripColor }} />
              </label>
            </div>
            {sizeChip(
              activeArtSymbol ? 'Größe' : 'Breite',
              activeArtSymbol ? 'Piktogrammgröße' : 'Pinselbreite und Deckkraft (Tasten 1, 2, 3 für dünn, mittel, dick; , und . feiner und breiter; C und X wechseln die Farbe)',
              activeArtSymbol ? artSymbolSize : artWidth,
              activeArtSymbol ? 20 : PEN_WIDTH_MIN, activeArtSymbol ? 180 : 42, activeArtSymbol ? 2 : PEN_WIDTH_FINE_STEP,
              (value) => activeArtSymbol ? setArtSymbolSize(value) : setArtWidth(value),
              activeArtSymbol ? String(artSymbolSize) : formatPenWidth(artWidth),
              Math.max(3, Math.min(12, activeArtSymbol ? artSymbolSize / 15 : artWidth / 3)),
              {
                pen: !activeArtSymbol,
                palette: (
                  <div className="lw-size-palette" role="group" aria-label="Deckkraft">
                    <span className="ftb-label">Deckkraft</span>
                    <label className="lw-size-slider">
                      <input aria-label="Deckkraft" type="range" min="12" max="100" step="1" value={Math.round(artOpacity * 100)} onChange={(event) => setArtOpacity(Number(event.target.value) / 100)} />
                      <output>{Math.round(artOpacity * 100)}%</output>
                    </label>
                  </div>
                ),
              },
            )}
            {brushHasKeepColor(artBrush) && <button
              type="button"
              className={`lw-draw-icon${markerKeepColor ? ' is-active' : ''}`}
              aria-pressed={markerKeepColor}
              aria-label="Farben nicht mischen"
              title="Ein Marker über einem anderen Marker lässt die vorhandene Farbe stehen"
              onClick={() => setMarkerKeepColor((on) => !on)}
            >
              <Blend size={16} />
            </button>}
            <button
              type="button"
              className={`lw-draw-icon lw-art-studio-button${artPanelOpen ? ' is-active' : ''}`}
              aria-pressed={artPanelOpen}
              aria-expanded={artPanelOpen}
              aria-label="Zeichenstudio"
              title="Zeichenstudio: Pinsel, Spezialfarben und Piktogramme"
              onClick={() => setArtPanelOpen((open) => {
                if (!open) {
                  setFigureLibraryOpen(false)
                  setGraphPanelOpen(false)
                }
                return !open
              })}
            >
              <Palette size={16} />
            </button>
          </div>
        ) : tool === 'eraser' ? <>
          <div className="lw-eraser-modes" role="radiogroup" aria-label="Radierermodus">
            <button type="button" role="radio" aria-checked={eraserMode === 'stroke'} className={eraserMode === 'stroke' ? 'is-active' : ''} title="Ein Strich verschwindet komplett, sobald der Radierer ihn berührt" onClick={() => setEraserMode('stroke')}>
              <Spline size={15} /> <span>Linienradierer</span>
            </button>
            <button type="button" role="radio" aria-checked={eraserMode === 'area'} className={eraserMode === 'area' ? 'is-active' : ''} title="Entfernt nur den Teil unter dem Radierer" onClick={() => setEraserMode('area')}>
              <Circle size={15} /> <span>Bereichsradierer</span>
            </button>
          </div>
          {sizeChip('Größe', 'Radiergröße (Tasten 1, 2, 3 für klein, mittel, groß; , und . kleiner und größer)', eraserSize, 1, 72, 1, setEraserSize, String(eraserSize), Math.max(3, Math.min(12, eraserSize / 5)))}
        </> : tool === 'laser' ? (
          <div className="lw-draw-toolgroup lw-colors" role="radiogroup" aria-label="Laserfarbe">
            {LASER_COLORS.map((color) => (
              <button
                key={color.id}
                type="button"
                role="radio"
                className={laserColorId === color.id ? 'is-active' : ''}
                aria-checked={laserColorId === color.id}
                aria-label={`Laserfarbe ${color.label}`}
                style={{ '--ink-color': color.hex } as React.CSSProperties}
                onClick={() => { setLaserColorId(color.id); saveLaserColorId(color.id) }}
              />
            ))}
          </div>
        ) : inkSelected ? (
          // The pen's colours stay in their place while ink is selected: one click paints the selection, the pen keeps its colour.
          <div className="lw-draw-toolgroup lw-colors" role="group" aria-label="Färben" data-ink-surface="selection-colors">
            {[...colorChoices, ...recentColors].map((color) => (
              <button
                key={color}
                type="button"
                aria-label={`Farbe ${color}`}
                style={{ '--ink-color': color } as React.CSSProperties}
                onClick={() => { recolorSelectedInk(color); keepBoardKeys() }}
              />
            ))}
          </div>
        ) : null}

        <i className="ftb-sep" aria-hidden="true" />
        <ToolbarMenu className="lw-ink-more" label="Mehr Werkzeuge" icon={<MoreHorizontal aria-hidden="true" size={16} strokeWidth={2} />} isolate>
          <span className="ftb-label">Werkzeuge</span>
          {moreInkTools.map(([id, entry]) => <Fragment key={id}>{inkMoreRow(entry.icon, entry.label, entry.title, entry.active, entry.onClick, entry.disabled, entry.toggle ? { toggle: true } : {})}</Fragment>)}
          {(rulerPose || setSquarePose || compassPose) && inkMoreRow(SlidersHorizontal, 'Optionen der Zeichenhilfen', 'Optionen der Zeichenhilfen: Einheit, Winkelraster, Magnet, Länge, Größe, Radius und Bögen', draftingSettings.panelOpen, () => updateDraftingSettings({ panelOpen: !draftingSettings.panelOpen }))}
          {inline && <>
            {sectionsEnabled && inkMode === 'writing' && inkMoreRow(ListCollapse, 'Abschnitt', 'Abschnitt mit Titelzeile einfügen · der Pfeil am Rand klappt den Inhalt ein', sectionPlacing === 'section', () => beginBandPlacement('section'))}
            {sectionsEnabled && inkMode === 'writing' && inkMoreRow(ListTree, 'Unterabschnitt', 'Unterabschnitt in den Abschnitt einfügen · die Breite am rechten Rand ziehen, der Text bleibt stehen', sectionPlacing === 'subsection', () => beginBandPlacement('subsection'))}
            <div className="ftb-rawrows">{mergeActions(false)}</div>
          </>}
          <label className="ftb-field">
            <span>Papierart</span>
            <select value={paperStyle} title={paperLabel[paperStyle]} onChange={(event) => changePaper(event.target.value as PaperStyle)}>
              {Object.entries(paperLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <hr className="ftb-rule" />
          {inline && inkMode === 'writing' && knownTrainingSampleCount === 0 && inkMoreRow(isImporting ? LoaderCircle : Sparkles, 'GlyphenWerk öffnen', 'GlyphenWerk öffnen', false, requestTraining, isImporting || isResettingTraining)}
          {inkLayout.customize && <>
            <hr className="ftb-rule" />
            <button type="button" role="menuitem" className="ftb-row" data-menu-close aria-label="Werkzeugleiste anpassen …" onClick={inkLayout.customize}>
              <SlidersHorizontal aria-hidden="true" size={15} strokeWidth={2} />
              <span>Werkzeugleiste anpassen …</span>
            </button>
          </>}
        </ToolbarMenu>
        <div className="lw-draw-toolgroup lw-view-controls" aria-label="Blattansicht">
          <button type="button" className="lw-draw-subtle lw-view-reset" aria-label="Ansicht zurücksetzen" title="Zoom und Drehung zurücksetzen (Strg+0 · Esc)" onClick={resetView} disabled={viewZoom === 1 && viewRotation === 0 && viewPan.x === 0 && viewPan.y === 0}>
            <PaperZoomPercent controller={paperView} zoom={viewZoom} />{viewRotation ? ` · ${viewRotation}°` : ''}
          </button>
        </div>
      </div>
        )
        if (inline) return portalInkToolbar(createPortal, toolbar, inkToolbarHost, inputActive && paneActive)
        return toolbar
      })()}

      {penQuickMenu && createPortal(
        <PenQuickMenu
          x={penQuickMenu.x}
          y={penQuickMenu.y}
          pointerId={penQuickMenu.pointerId}
          tools={quickMenuTools}
          colors={quickMenuColors}
          activeColor={quickMenuColor}
          onTool={chooseQuickMenuTool}
          onColor={chooseQuickMenuColor}
          onClose={closePenQuickMenu}
        />,
        document.body,
      )}

      {(rulerPose || setSquarePose || compassPose)
        && draftingSettings.panelOpen
        && !(inkMode === 'drawing' && tool === 'pen' && artPanelOpen)
        && !figureLibraryOpen && !graphPanelOpen
        && (!inline || inputActive)
        && (inline ? (node: ReactNode) => createPortal(node, document.body) : (node: ReactNode) => node)(
        <DraftingPanel
          className={inline ? 'is-viewport-chrome' : ''}
          settings={draftingSettings}
          ruler={rulerPose}
          setSquare={setSquarePose}
          compass={compassPose}
          onSettingsChange={updateDraftingSettings}
          onPose={(kind, pose) => {
            activeDraftingKindRef.current = kind
            setActiveDraftingKind(kind)
            setDraftingPose(kind, pose)
          }}
          onHide={(kind) => setDraftingPose(kind, null)}
          onRecentre={recentreDraftingTool}
          parallelTools={parallelTools}
          pickKind={draftingPick?.kind ?? null}
          onToggleParallel={toggleParallelShift}
          onTogglePick={toggleDraftingPick}
          onResetParallel={resetParallelShift}
          onParallelStep={stepParallelShift}
          onCompassDraw={handleCompassDraw}
          onOpenLayers={() => setLayersPanelOpen(true)}
          onClose={() => updateDraftingSettings({ panelOpen: false })}
        />,
      )}

      {layersPanelOpen && (!inline || inputActive) && createPortal(
        <ConstructionLayersPanel
          layers={constructionLayers}
          activeId={activeLayerId}
          counts={layerCounts}
          defaultColor={draftingSettings.constructionColor}
          constructionMode={draftingSettings.constructionMode}
          onActive={(id) => commitLayers(layersRef.current, { active: id, scope: 'view' })}
          onVisible={setLayerVisible}
          onLocked={(id, locked) => commitLayers(patchLayer(layersRef.current, id, { locked }), { scope: 'note' })}
          onColor={(id, color) => {
            commitLayers(patchLayer(layersRef.current, id, { color: color ?? undefined }), { scope: 'note' })
            // Strokes keep a fallback colour for other apps: follow the layer.
            const fallback = layerColorOf(id)
            const next = strokesRef.current.map((stroke) => (
              stroke.construction === true && layerIdOfStroke(layersRef.current, stroke) === id && stroke.color !== fallback
                ? { ...stroke, color: fallback }
                : stroke
            ))
            if (next.some((stroke, index) => stroke !== strokesRef.current[index])) {
              pushInkUndo()
              selectedStrokeIndexesRef.follow(strokesRef.current, next)
              strokesRef.current = next
              committedCanvasDirtyRef.current = true
              scheduleRedraw()
              updateHistoryState()
              bumpInkRevision()
            }
          }}
          onRename={(id, name) => {
            const layer = layersRef.current.find((candidate) => candidate.id === id)
            if (layer && name.trim() !== (layer.name || layerLabel(layer, layersRef.current.indexOf(layer)))) commitLayers(patchLayer(layersRef.current, id, { name }), { scope: 'note' })
          }}
          onAdd={addConstructionLayer}
          onDelete={deleteConstructionLayer}
          onReorder={(id, toIndex) => commitLayers(moveLayer(layersRef.current, id, toIndex), { scope: 'note' })}
          onShowAll={() => { updateDraftingSettings({ showConstruction: true }); commitLayers(setAllVisible(layersRef.current, true), { scope: 'view' }) }}
          onHideAll={() => commitLayers(setAllVisible(layersRef.current, false), { scope: 'view' })}
          onToggleMode={() => updateDraftingSettings({ constructionMode: !draftingSettings.constructionMode })}
          onClose={() => setLayersPanelOpen(false)}
        />,
        document.body,
      )}

      {graphPanelOpen && (!inline || inputActive) && (inline ? (node: ReactNode) => createPortal(node, document.body) : (node: ReactNode) => node)(
        <aside
          className={`lw-figure-library lw-graph-panel ${inline ? 'is-viewport-chrome' : ''}`}
          aria-label="Funktionsgraph"
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              setGraphPanelOpen(false)
            }
          }}
        >
          <header className="lw-figure-library-head">
            <span><ChartSpline size={16} /></span>
            <div>
              <strong>Funktionsgraph</strong>
              <small>Tippen setzt die Formel auf die Seite.</small>
            </div>
            <button type="button" className="lw-draw-icon" aria-label="Funktionsgraph schließen" onClick={() => setGraphPanelOpen(false)}><X size={16} /></button>
          </header>
          <label className="lw-graph-formula">
            <span>Funktionsformel</span>
            <input
              type="text"
              value={graphExpression}
              placeholder="sin(x)"
              aria-label="Funktionsformel"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setGraphExpression(event.target.value.slice(0, 180))}
              onKeyDown={(event) => {
                event.stopPropagation()
                if (event.key === 'Enter') {
                  event.preventDefault()
                  event.currentTarget.blur()
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setGraphPanelOpen(false)
                }
              }}
            />
          </label>
          <div className="lw-graph-presets" role="group" aria-label="Funktionsgraph">
            {GRAPH_PRESETS.map((preset) => (
              <button
                type="button"
                key={preset}
                className={graphExpression.trim() === preset ? 'is-active' : ''}
                aria-pressed={graphExpression.trim() === preset}
                onClick={() => setGraphExpression(preset)}
              >
                {preset}
              </button>
            ))}
          </div>
          {graphPreview.error ? <p className="lw-graph-error">{graphPreview.error}</p> : (
            <div className="lw-graph-preview" aria-hidden="true">
              <FigureGlyph paths={graphPreview.paths} strokeWidth={Math.min(6, Math.max(0.4, 24 * figureLineWidth / figureSize))} />
            </div>
          )}
          <div className="lw-graph-domain">
            <label>
              <span>x-Minimum</span>
              <input
                type="number"
                aria-label="x-Minimum"
                step="any"
                value={graphXMin}
                onChange={(event) => {
                  const value = Number(event.target.value)
                  if (Number.isFinite(value)) setGraphXMin(Math.min(1_000_000, Math.max(-1_000_000, value)))
                }}
                onKeyDown={(event) => event.stopPropagation()}
              />
            </label>
            <label>
              <span>x-Maximum</span>
              <input
                type="number"
                aria-label="x-Maximum"
                step="any"
                value={graphXMax}
                onChange={(event) => {
                  const value = Number(event.target.value)
                  if (Number.isFinite(value)) setGraphXMax(Math.min(1_000_000, Math.max(-1_000_000, value)))
                }}
                onKeyDown={(event) => event.stopPropagation()}
              />
            </label>
          </div>
          <div className="lw-figure-controls">
            <label>
              <span>Größe</span>
              <input aria-label="Größe der Figur" type="range" min={40} max={320} step={2} value={figureSize} onChange={(event) => setFigureSize(Number(event.target.value))} />
              <output>{figureSize}</output>
            </label>
            {figureLineWidthControl() && (
              <label>
                <span>Linienstärke</span>
                <input
                  aria-label="Linienstärke der Figur"
                  type="range"
                  min={FIGURE_LINE_MIN}
                  max={FIGURE_LINE_MAX}
                  step={FIGURE_LINE_STEP}
                  value={figureLineWidth}
                  onChange={(event) => setFigureLineWidth(clampFigureLineWidth(Number(event.target.value), figureLineWidth))}
                />
                <output>{figureLineWidth}</output>
              </label>
            )}
          </div>
        </aside>,
      )}

      {figureLibraryOpen && (!inline || inputActive) && (inline ? (node: ReactNode) => createPortal(node, document.body) : (node: ReactNode) => node)(
        <aside
          className={`lw-figure-library ${inline ? 'is-viewport-chrome' : ''}`}
          aria-label="Figurenbibliothek"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <header className="lw-figure-library-head">
            <span><Box size={16} /></span>
            <div>
              <strong>Figuren und Körper</strong>
              <small>{figureGroup === 'points' ? 'Punkte verbinden, dann auf die Seite tippen.' : 'Tippen setzt die Figur. Die Regler gelten für die nächste Figur.'}</small>
            </div>
            <button type="button" className="lw-draw-icon" aria-label="Figurenbibliothek schließen" onClick={() => setFigureLibraryOpen(false)}><X size={16} /></button>
          </header>
          <div className="lw-figure-groups" role="group" aria-label="Figuren und Körper">
            <button type="button" className={figureGroup === 'plane' ? 'is-active' : ''} aria-pressed={figureGroup === 'plane'} onClick={() => showFigureGroup('plane')}>Fläche</button>
            <button type="button" className={figureGroup === 'solid' ? 'is-active' : ''} aria-pressed={figureGroup === 'solid'} onClick={() => showFigureGroup('solid')}>Körper</button>
            <button type="button" className={figureGroup === 'points' ? 'is-active' : ''} aria-pressed={figureGroup === 'points'} onClick={() => showFigureGroup('points')}>Punkte</button>
          </div>
          {figureGroup === 'points' ? <>
            <PointCanvasPanel
              drawing={pointDrawing}
              pen={pointPen}
              color={inkMode === 'drawing' ? inkColorForBrush(artBrush, penColor, artColor) : penColor}
              onTap={tapPointDot}
              onUndo={undoPointDot}
              onClear={() => { setPointDrawing(emptyPointDrawing(pointDrawing.grid, pointDrawing.cells)); setPointPen({ lifted: true }) }}
              onLift={() => setPointPen({ lifted: true })}
              onGrid={changePointGrid}
              onInsert={insertPointDrawingInView}
            />
            <div className="lw-figure-controls">
              <label>
                <span>Größe</span>
                <input aria-label="Größe der Zeichnung" type="range" min={40} max={320} step={2} value={figureSize} onChange={(event) => setFigureSize(Number(event.target.value))} />
                <output>{figureSize}</output>
              </label>
            </div>
          </> : <>
          <div className="lw-figure-grid">
            {MATH_FIGURES.filter((figure) => figure.group === figureGroup).map((figure) => (
              <button
                type="button"
                key={figure.id}
                className={figure.id === figureId ? 'is-active' : ''}
                aria-pressed={figure.id === figureId}
                title={figure.label}
                onClick={() => selectMathFigure(figure.id)}
              >
                <FigureGlyph
                  paths={figure.id === figureId ? activeFigurePaths : figureCatalogPaths.get(figure.id) ?? []}
                  strokeWidth={figure.id === figureId ? Math.min(6, Math.max(0.4, 24 * figureLineWidth / figureSize)) : 1.4}
                />
                <small>{figure.label}</small>
              </button>
            ))}
          </div>
          <div className="lw-figure-controls">
            {(MATH_FIGURES.find((figure) => figure.id === figureId)?.params ?? []).map((param) => (
              <label key={param.id}>
                <span>{param.label}</span>
                <input
                  type="range"
                  min={param.min}
                  max={param.max}
                  step={param.step}
                  value={figureParams[param.id] ?? param.value}
                  aria-label={param.label}
                  onChange={(event) => {
                    const value = Number(event.target.value)
                    setFigureParams((current) => clampFigureParams(figureId, { ...current, [param.id]: value }))
                  }}
                />
                <output>{figureParamText(param, figureParams[param.id] ?? param.value)}</output>
              </label>
            ))}
            <label>
              <span>Größe</span>
              <input aria-label="Größe der Figur" type="range" min={40} max={320} step={2} value={figureSize} onChange={(event) => setFigureSize(Number(event.target.value))} />
              <output>{figureSize}</output>
            </label>
            {figureLineWidthControl() && (
              <label>
                <span>Linienstärke</span>
                <input
                  aria-label="Linienstärke der Figur"
                  type="range"
                  min={FIGURE_LINE_MIN}
                  max={FIGURE_LINE_MAX}
                  step={FIGURE_LINE_STEP}
                  value={figureLineWidth}
                  onChange={(event) => setFigureLineWidth(clampFigureLineWidth(Number(event.target.value), figureLineWidth))}
                />
                <output>{figureLineWidth}</output>
              </label>
            )}
            <label>
              <span>Drehung</span>
              <input aria-label="Drehung der Figur" type="range" min={-180} max={180} step={5} value={figureRotation} onChange={(event) => setFigureRotation(Number(event.target.value))} />
              <output>{figureRotation}°</output>
            </label>
          </div>
          </>}
        </aside>,
      )}

      {inkMode === 'drawing' && tool === 'pen' && artPanelOpen && (!inline || inputActive) && (inline ? (node: ReactNode) => createPortal(node, document.body) : (node: ReactNode) => node)(
      <aside className={`lw-art-studio ${inline ? 'is-viewport-chrome' : ''}`} aria-label="Zeichenstudio">
        <header>
          <span><Palette size={17} /></span>
          <div><strong>Zeichenstudio</strong><small>{artStudioTab === 'brushes' ? 'Strichart und Druckverhalten wählen' : artStudioTab === 'colors' ? 'Vollfarben und Spezialtinten kombinieren' : 'Icons direkt auf der Seite platzieren'}</small></div>
          <button type="button" className="lw-draw-icon" aria-label="Zeichenstudio einklappen" onClick={() => setArtPanelOpen(false)}><X size={16} /></button>
        </header>

        <nav className="lw-art-studio-tabs" role="tablist" aria-label="Bereiche des Zeichenstudios">
          <button type="button" role="tab" id="lw-art-tab-brushes" aria-controls="lw-art-brushes-panel" aria-selected={artStudioTab === 'brushes'} className={artStudioTab === 'brushes' ? 'is-active' : ''} onClick={() => setArtStudioTab('brushes')}><Paintbrush size={15} /><span><strong>Pinsel</strong><small>8 Werkzeuge</small></span></button>
          <button type="button" role="tab" id="lw-art-tab-colors" aria-controls="lw-art-colors-panel" aria-selected={artStudioTab === 'colors'} className={artStudioTab === 'colors' ? 'is-active' : ''} onClick={() => setArtStudioTab('colors')}><Palette size={15} /><span><strong>Farben</strong><small>Voll- &amp; Spezialtinte</small></span></button>
          <button type="button" role="tab" id="lw-art-tab-symbols" aria-controls="lw-art-symbols-panel" aria-selected={artStudioTab === 'symbols'} className={artStudioTab === 'symbols' ? 'is-active' : ''} onClick={() => setArtStudioTab('symbols')}><Shapes size={15} /><span><strong>Piktogramme</strong><small>25 Motive</small></span></button>
        </nav>

        <div className="lw-art-studio-body">
          {artStudioTab === 'brushes' && <section id="lw-art-brushes-panel" className="lw-art-brush-section" role="tabpanel" aria-labelledby="lw-art-tab-brushes">
            <div className="lw-art-section-head"><strong id="lw-art-brush-title">Pinsel</strong><span>{activeArtBrush.description}</span></div>
            <div className="lw-art-brushes">
              {ART_BRUSHES.map((brush) => <button
                type="button"
                key={brush.id}
                className={artBrush === brush.id ? 'is-active' : ''}
                aria-pressed={artBrush === brush.id}
                title={`${brush.label}: ${brush.description}`}
                onClick={() => chooseArtBrush(brush)}
              >
                <span className={`lw-art-brush-preview is-${brush.id}`}><i /></span>
                <small>{brush.label}</small>
              </button>)}
            </div>
          </section>}

          {artStudioTab === 'colors' && <section id="lw-art-colors-panel" className="lw-art-color-section" role="tabpanel" aria-labelledby="lw-art-tab-colors">
            <div className="lw-art-section-head"><strong id="lw-art-color-title">Farben</strong><span>{artEffect === 'solid' ? 'Vollfarbe' : 'Spezialtinte'}</span></div>
            <div className="lw-art-solid-colors" aria-label="Vollfarben">
              {artColorChoices.map((color) => <button
                type="button"
                key={color}
                className={artEffect === 'solid' && artColor === color ? 'is-active' : ''}
                aria-label={`Zeichenfarbe ${color}`}
                aria-pressed={artEffect === 'solid' && artColor === color}
                style={{ '--art-ink': color } as React.CSSProperties}
                onClick={() => { setArtColor(color); setArtEffect('solid') }}
              />)}
              <label className="lw-art-custom-color" title="Eigene Zeichenfarbe">
                <input type="color" value={artColor} onChange={(event) => { setArtColor(event.target.value); setArtEffect('solid') }} />
                <span style={{ background: artColor }} />
              </label>
            </div>
            <div className="lw-art-special-inks" aria-label="Spezialfarben">
              {SPECIAL_INKS.map((ink) => <button
                type="button"
                key={ink.id}
                className={artEffect === ink.id ? 'is-active' : ''}
                aria-pressed={artEffect === ink.id}
                aria-label={`${ink.label} Spezialtinte`}
                title={`${ink.label} Spezialtinte`}
                onClick={() => chooseSpecialInk(ink.id)}
              >
                <i style={{ '--art-ink': ink.css } as React.CSSProperties} />
                <span>{ink.label}</span>
              </button>)}
            </div>
          </section>}

          <section className="lw-art-control-section" aria-label="Pinseleinstellungen">
            {activeArtSymbol ? <>
              <label><span><strong>Größe</strong><small>20–180 px</small></span><input aria-label="Piktogrammgröße" type="range" min="20" max="180" step="2" value={artSymbolSize} onChange={(event) => setArtSymbolSize(Number(event.target.value))} /><output>{artSymbolSize}</output></label>
              <label><span><strong>Drehung</strong><small>frei ausrichten</small></span><input aria-label="Piktogrammdrehung" type="range" min="-180" max="180" step="5" value={artSymbolRotation} onChange={(event) => setArtSymbolRotation(Number(event.target.value))} /><output>{artSymbolRotation}°</output></label>
            </> : <label><span><strong>Breite</strong><small>1–43 px</small></span><input type="range" min={penWidthShown(PEN_WIDTH_MIN)} max={penWidthShown(42)} step="0.1" value={penWidthShown(artWidth)} onChange={(event) => setArtWidth(penWidthStored(Number(event.target.value)))} /><output>{formatPenWidth(artWidth)}</output></label>}
            <label><span><strong>Deckkraft</strong><small>für sanfte Überlagerungen</small></span><input type="range" min="12" max="100" step="1" value={Math.round(artOpacity * 100)} onChange={(event) => setArtOpacity(Number(event.target.value) / 100)} /><output>{Math.round(artOpacity * 100)}%</output></label>
            <div className="lw-art-current-stroke"><span className={activeArtSymbol ? 'is-symbol' : ''} style={{ '--art-ink': artEffect === 'solid' ? artColor : SPECIAL_INKS.find(({ id }) => id === artEffect)?.css, '--art-opacity': artOpacity, '--art-width': `${Math.min(20, Math.max(2, artWidth))}px`, color: artColor } as React.CSSProperties}>{activeArtSymbol && <ArtSymbolPreview symbol={activeArtSymbol} size={29} />}</span><small>{activeArtSymbol ? activeArtSymbol.label : 'Aktueller Strich'}</small></div>
          </section>

          {artStudioTab === 'symbols' && <section id="lw-art-symbols-panel" className="lw-art-symbol-section" role="tabpanel" aria-labelledby="lw-art-tab-symbols">
            <div className="lw-art-symbol-heading">
              <div className="lw-art-section-head"><strong id="lw-art-symbol-title">Icons &amp; Piktogramme</strong><span>Symbol wählen · auf die Seite tippen</span></div>
              <div className="lw-art-symbol-categories" aria-label="Piktogramm-Kategorien">
                {ART_SYMBOL_CATEGORIES.map((category) => <button type="button" key={category.id} className={artSymbolCategory === category.id ? 'is-active' : ''} aria-pressed={artSymbolCategory === category.id} onClick={() => setArtSymbolCategory(category.id)}>{category.label}</button>)}
              </div>
            </div>
            <div className="lw-art-symbols" aria-label="Icon- und Piktogrammbibliothek">
              {visibleArtSymbols.map((symbol) => <button
                type="button"
                key={symbol.id}
                className={artSymbolId === symbol.id ? 'is-active' : ''}
                aria-label={`${symbol.label} einfügen`}
                aria-pressed={artSymbolId === symbol.id}
                title={`${symbol.label} einfügen`}
                onClick={() => chooseArtSymbol(symbol)}
              ><ArtSymbolPreview symbol={symbol} size={22} /><small>{symbol.label}</small></button>)}
            </div>
          </section>}
        </div>
      </aside>)}

      <div className={`lw-draw-workspace ${conversionOpen ? 'has-conversion' : ''}`}>
        <div className="lw-canvas-shell">
          <div className="lw-canvas-glow" />
          <div
            ref={surfaceRef}
            className={`lw-canvas-surface ${paintToolClass}`}
            onContextMenu={inline ? (event) => {
              const action = tabletButtonActionFromPointer(effectiveButtonsRef.current, event.nativeEvent, true)
              if (action !== 'os') event.preventDefault()
            } : undefined}
          >
            <canvas ref={committedCanvasRef} className="lw-tablet-canvas lw-tablet-canvas-committed" aria-hidden="true" />
            <canvas
              ref={canvasRef}
              className={`lw-tablet-canvas lw-tablet-canvas-live ${paintToolClass} ${inputActive ? INLINE_INK_ACTIVE_CLASS : ''}`}
              tabIndex={-1}
              aria-label={selectionMode
                ? selectionPurpose === 'math-correction' ? 'Rechenweg zur mathematischen Korrektur auswählen' : selectionPurpose === 'edit' ? 'Handschrift zum Verschieben einrahmen' : 'Bereich für Handschrifterkennung auswählen'
                : tool === 'laser' ? 'Laserpointer' : graphPanelOpen ? 'Funktionsgraph einfügen' : tool === 'select' ? 'Ausgewählte Handschrift verschieben' : inkMode === 'drawing' ? activeArtSymbol ? `Piktogramm ${activeArtSymbol.label} auf Seite platzieren` : `Zeichenfläche mit ${activeArtBrush.label}` : 'Druckempfindliche Handschriftfläche'}
              onPointerDown={inline ? undefined : handlePointerDown}
              onPointerMove={inline ? undefined : handlePointerMove}
              onPointerUp={inline ? undefined : finishPointer}
              onPointerCancel={inline ? undefined : finishPointer}
              onLostPointerCapture={inline ? undefined : finishPointer}
              onContextMenu={(event) => {
                const action = tabletButtonActionFromPointer(effectiveButtonsRef.current, event.nativeEvent, true)
                if (action !== 'os') event.preventDefault()
              }}
            />
            {(rulerPose || setSquarePose || compassPose) && (
              <DraftingGuides
                sourceWidth={sourceWidth}
                sourceHeight={sourceHeight}
                ruler={rulerPose}
                setSquare={setSquarePose}
                compass={compassPose}
                settings={draftingSettings}
                readout={draftingReadout}
                onMove={(kind, pose) => {
                  // A length or width pulled by hand becomes the default for the next ruler.
                  if (kind === 'ruler') {
                    const current = rulerPoseRef.current
                    const patch: Partial<DraftingSettings> = {}
                    if (pose.lengthMm && pose.lengthMm !== current?.lengthMm) patch.rulerLengthMm = pose.lengthMm
                    if (pose.widthMm && pose.widthMm !== current?.widthMm) patch.rulerWidthMm = pose.widthMm
                    if (patch.rulerLengthMm !== undefined || patch.rulerWidthMm !== undefined) updateDraftingSettings(patch)
                  }
                  setDraftingPose(kind, pose)
                }}
                onCompassDraw={handleCompassDraw}
                snapInk={compassSnapInk}
                hideConstruction={!draftingSettings.showConstruction}
                gridMm={paperSquareStyleMm(paperStyle, settings.paperSquareMm)}
                turnSnap={turnSnapRef.current}
                onActivate={activateDraftingTool}
                parallelTools={parallelTools}
                pickKind={draftingPick?.kind ?? null}
                pickPoints={draftingPick?.points}
                onToggleParallel={toggleParallelShift}
                onTogglePick={toggleDraftingPick}
                onResetParallel={resetParallelShift}
              />
            )}
            {aiPlacement && (
              <AiConstructionGhost
                drawing={aiPlacement.drawing}
                scale={aiPlacement.scale}
                sourceWidth={sourceWidth}
                // The element the ink's 0–1 coordinates refer to: the same one readDraftingDisplay measures.
                sheet={() => {
                  const surface = surfaceRef.current
                  const canvas = canvasRef.current
                  const paper = inline ? (surface?.closest('.unified-paper') ?? canvas?.closest('.unified-paper') ?? null) as HTMLElement | null : null
                  return paper ?? surface ?? canvas
                }}
                onPlace={(center) => {
                  const current = aiPlacementRef.current
                  if (!current) return
                  const blocked = placementBlock({
                    loadFailed: inkLoadFailedRef.current,
                    ready: inkReadyRef.current,
                    busy: exportingCanvasRef.current || restoringCanvasRef.current,
                  })
                  if (blocked === 'read-only') {
                    setAiPlacement(null)
                    setNotice({ kind: 'error', text: 'Die gespeicherte Zeichnung konnte nicht gelesen werden.' })
                    current.finish({ placed: false })
                    return
                  }
                  if (blocked === 'loading') {
                    // The ghost stays: the next click places once the page is ready.
                    setNotice({ kind: 'info', text: 'Die Handschrift wird noch geladen – bitte kurz warten.' })
                    return
                  }
                  setAiPlacement(null)
                  current.finish(placeAiConstruction(current.drawing, current.scale, center))
                }}
                onCancel={() => {
                  const current = aiPlacementRef.current
                  setAiPlacement(null)
                  current?.finish({ placed: false })
                }}
              />
            )}
            {sectionBands}
            {sectionTitleBands}
            <div className="lw-page-overlay" ref={pageOverlayRef}>
            {selectionLoop.length > 1 && selectionPurpose === 'edit' && <svg className="lw-selection-loop" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
              <polygon points={selectionLoop.map((point) => `${point.x},${point.y}`).join(' ')} />
            </svg>}
            {tapTool === 'midpoint' && midpointA && <>
              {midpointHover && <svg className="lw-midpoint-line" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
                <line x1={midpointA.x} y1={midpointA.y} x2={midpointHover.x} y2={midpointHover.y} />
              </svg>}
              <i className="lw-midpoint-dot" aria-hidden="true" style={{ left: `${midpointA.x * 100}%`, top: `${midpointA.y * 100}%` }} />
              {midpointHover && <i className="lw-midpoint-dot is-middle" aria-hidden="true" style={{ left: `${(midpointA.x + midpointHover.x) * 50}%`, top: `${(midpointA.y + midpointHover.y) * 50}%` }} />}
            </>}
            {selectionRect && <div
              ref={setSelectionBox}
              className={`lw-selection-rect ${selectionMode ? 'is-selecting' : 'is-selected'} ${selectionPurpose === 'edit' && !selectionMode ? 'is-editable' : ''}`}
              style={{
                left: `${selectionRect.x * 100}%`,
                top: `${selectionRect.y * 100}%`,
                width: `${selectionRect.width * 100}%`,
                height: `${selectionRect.height * 100}%`,
              }}
              onPointerDown={(event) => {
                if (selectionPurpose !== 'edit' || selectionMode) return
                event.stopPropagation()
                if (heldRef.current || insertStep.running) { event.preventDefault(); return }
                const live = inkDragRef.current
                // A second pointer (a finger while the pen drags) must not take over a live drag.
                // A stale drag (box gone or capture lost) never blocks a new one.
                if (live && live.pointerId !== event.pointerId && live.box?.isConnected && live.box.hasPointerCapture(live.pointerId)) return
                event.currentTarget.setPointerCapture(event.pointerId)
                const point = pointFromEvent(event.nativeEvent)
                if (!point) return
                const grip = (event.target as HTMLElement).closest<HTMLElement>('[data-handle]')?.dataset.handle
                const rotating = Boolean((event.target as HTMLElement).closest('[data-rotate]'))
                if (rotating) {
                  // Two quick taps on the handle open the angle field (the box holds the pointer, so no dblclick reaches the handle).
                  const last = lastTurnTapRef.current
                  const now = performance.now()
                  if (last && now - last.t < 450 && Math.hypot(event.clientX - last.x, event.clientY - last.y) < 12) {
                    lastTurnTapRef.current = null
                    // After this press the browser focuses the handle; the field opens once that is done.
                    window.setTimeout(openAngleEditor, 0)
                    return
                  }
                  lastTurnTapRef.current = { t: now, x: event.clientX, y: event.clientY }
                }
                // A turn pivots about the middle the selected ink had when it was first turned (and moves with its shifts).
                const session = rotating ? inkTurnSessionFor(selectedStrokeIndexesRef.current) : null
                const pivotX = session ? session.pivotX + session.shiftX : selectionRect.x + selectionRect.width / 2
                const pivotY = session ? session.pivotY + session.shiftY : selectionRect.y + selectionRect.height / 2
                // A resize works on the ink's own box; the box on screen is that plus its padding, so the opposite corner of the ink stays put.
                const tight = !rotating && isInkSelectHandle(grip)
                  ? tightBoundsOfInkIndexes(strokesRef.current, selectedStrokeIndexesRef.current, inkExtentOf)
                  : null
                const startAngle = rotating ? inkAngleAt(point.x, point.y, pivotX, pivotY, inkPageAspect()) : 0
                if (rotating) event.currentTarget.style.cursor = 'grabbing'
                inkDragRef.current = {
                  kind: rotating ? 'rotate' : isInkSelectHandle(grip) ? 'scale' : 'move',
                  pointerId: event.pointerId,
                  startX: point.x,
                  startY: point.y,
                  origin: selectionRect,
                  committed: false,
                  handle: isInkSelectHandle(grip) ? grip : 'se',
                  base: session ? session.base : strokesRef.current.slice(),
                  target: null,
                  shift: { dx: 0, dy: 0 },
                  applied: null,
                  pivotX,
                  pivotY,
                  startAngle,
                  turn: null,
                  commitTurn: null,
                  session,
                  angle: session?.total ?? 0,
                  pointerAngle: startAngle,
                  rawAngle: session?.total ?? 0,
                  held: null,
                  detent: null,
                  tight: tight ?? selectionRect,
                  factors: tight ? stampFactorRange(strokesRef.current, selectedStrokeIndexesRef.current) : { min: 0, max: Number.POSITIVE_INFINITY },
                  box: event.currentTarget,
                  mode: 'pending',
                  phase: 'painting',
                  waited: 0,
                }
                if (rotating && session) armInkTurnDial(event.currentTarget, session, selectionRect)
              }}
              onPointerMove={(event) => {
                const drag = inkDragRef.current
                const point = pointFromEvent(event.nativeEvent)
                if (!drag || !point || drag.pointerId !== event.pointerId) return
                const x = point.x
                const y = point.y
                const dx = x - drag.startX
                const dy = y - drag.startY
                if (!drag.committed && (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001)) {
                  pushInkUndo()
                  selectionOriginRef.current = null
                  selectionMovedRef.current = true
                  drag.committed = true
                  event.currentTarget.dataset.dragging = ''
                  updateHistoryState()
                }
                if (drag.mode === 'pending' && drag.committed) drag.mode = beginInkDragProxy(drag) ? 'proxy' : 'live'
                if (drag.mode === 'proxy') {
                  // A cached bitmap of the selection moves; the strokes change once, on pointerup.
                  if (drag.kind === 'move') {
                    drag.shift = { dx, dy }
                  } else if (drag.kind === 'rotate') {
                    inkTurnAt(drag, x, y, { shift: event.shiftKey, alt: event.altKey })
                  } else {
                    drag.applied = resizeInkRect(drag.tight, drag.handle, dx, dy, {
                      freeStretch: event.shiftKey,
                      pageAspect: sourceHeightRef.current / Math.max(1, sourceWidthRef.current),
                      minFactor: drag.factors.min,
                      maxFactor: drag.factors.max,
                    })
                    event.currentTarget.style.cursor = inkSelectHandleCursor(drag.handle, drag.applied.scaleX, drag.applied.scaleY)
                  }
                  if (drag.phase === 'ready') scheduleInkDragProxy()
                  return
                }
                if (drag.kind === 'move') {
                  if (!drag.committed) return
                  // Coalesce pointer moves into one stroke rebuild + render per animation frame.
                  const pending = inkMovePendingRef.current
                  pending.dx += dx
                  pending.dy += dy
                  drag.startX = x
                  drag.startY = y
                  if (inkMoveFrameRef.current === null) {
                    inkMoveFrameRef.current = requestAnimationFrame(flushInkMove)
                  }
                  return
                }
                if (!drag.committed) return
                if (drag.kind === 'rotate') {
                  inkTurnAt(drag, x, y, { shift: event.shiftKey, alt: event.altKey })
                  if (inkMoveFrameRef.current === null) inkMoveFrameRef.current = requestAnimationFrame(flushInkMove)
                  return
                }
                // Past the opposite side the box mirrors; the cursor follows the flipped grip.
                drag.target = resizeInkRect(drag.tight, drag.handle, dx, dy, {
                  freeStretch: event.shiftKey,
                  pageAspect: sourceHeightRef.current / Math.max(1, sourceWidthRef.current),
                  minFactor: drag.factors.min,
                  maxFactor: drag.factors.max,
                })
                event.currentTarget.style.cursor = inkSelectHandleCursor(drag.handle, drag.target.scaleX, drag.target.scaleY)
                if (inkMoveFrameRef.current === null) {
                  inkMoveFrameRef.current = requestAnimationFrame(flushInkMove)
                }
              }}
              onPointerUp={(event) => { if (inkDragRef.current && inkDragRef.current.pointerId !== event.pointerId) return; endInkDrag(event.currentTarget) }}
              onPointerCancel={(event) => { if (inkDragRef.current && inkDragRef.current.pointerId !== event.pointerId) return; endInkDrag(event.currentTarget) }}
            >
              {(selectionMode || selectionPurpose !== 'edit') && <span>{selectionMode
                ? selectionPurpose === 'math-correction' ? 'Rechenweg auswählen' : selectionPurpose === 'edit' ? 'Handschrift einrahmen' : 'Auswählen'
                : 'Wird konvertiert'}</span>}
              {selectionPurpose === 'edit' && !selectionMode && INK_SELECT_HANDLES.map((handle) => (
                <i key={handle} data-handle={handle} className={`lw-selection-scale is-${handle}`} title='Ziehen skaliert gleichmässig · Umschalt streckt frei · über die andere Seite hinaus spiegelt' />
              ))}
              {selectionPurpose === 'edit' && !selectionMode && <>
                <i className="lw-selection-dial" aria-hidden="true">{Array.from({ length: 24 }, (_, mark) => <b key={mark} data-mark={mark} className={mark % 3 === 0 ? 'is-strong' : undefined} />)}</i>
                <i className="lw-selection-axis" aria-hidden="true" />
                <div className="lw-selection-turn">
                  <button
                    type="button"
                    data-rotate
                    className="lw-selection-rotate"
                    title="Auswahl drehen: ziehen · Alt: frei · Umschalt: 15°-Schritte · Pfeiltasten: 1° · Doppelklick: Winkel eingeben"
                    aria-label="Auswahl drehen"
                    onKeyDown={turnHandleKey}
                  ><RotateCw size={14} aria-hidden="true" /></button>
                  {angleEdit !== null && <input
                    className="lw-selection-angle-input"
                    type="number"
                    step={0.1}
                    inputMode="decimal"
                    aria-label="Winkel in Grad"
                    value={angleEdit}
                    autoFocus
                    onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => setAngleEdit(event.target.value)}
                    onPointerDown={(event) => event.stopPropagation()}
                    onKeyDown={angleEditorKey}
                    onBlur={() => commitAngleEdit(false)}
                  />}
                </div>
                <output className="lw-selection-angle" aria-hidden="true" />
              </>}
              {selectionPurpose === 'edit' && !selectionMode && (
                <SelectionBar box={selectionBox}>
                <div className="lw-selection-actions" role="toolbar" aria-label="Auswahl bearbeiten" onPointerDown={(event) => event.stopPropagation()} onPointerUp={(event) => event.stopPropagation()}>
                  {aiAskOn && <button type="button" className="lw-ai-ask" onClick={(event) => askAiAboutStrokes(selectedStrokeIndexesRef.current, event.currentTarget)} title={uiText('Mit AI beantworten: die Handschrift als Bild an deinen AI-Anbieter senden', 'Answer with AI: send the handwriting to your AI provider as a picture')} aria-label={uiText('Mit AI beantworten', 'Answer with AI')}><Sparkles size={14} /></button>}
                  {(constructionLayers.length > 1 || layersPanelOpen || draftingSettings.constructionMode) && (
                    <span className="lw-layer-move">
                      <button type="button" aria-haspopup="menu" aria-expanded={layerMoveOpen} onClick={() => setLayerMoveOpen((open) => !open)} title="Auswahl auf eine Konstruktionsebene verschieben" aria-label="Auf Ebene verschieben" data-layer-move><Layers size={14} /></button>
                      {layerMoveOpen && (
                        <span className="lw-layer-move-menu" role="menu" aria-label="Ebene wählen">
                          {constructionLayers.map((layer, index) => (
                            <button key={layer.id} type="button" role="menuitem" data-layer-move-to={layer.id} onClick={() => { moveSelectedInkToLayer(layer.id); setLayerMoveOpen(false) }}>
                              <i style={{ background: layer.color ?? draftingSettings.constructionColor }} /><span data-i18n-ignore>{layerLabel(layer, index)}</span>
                            </button>
                          ))}
                        </span>
                      )}
                    </span>
                  )}
                  <button type="button" onClick={() => { rotateSelectedInk(-90); keepBoardKeys() }} title="Auswahl um 90° nach links drehen (Strg+Umschalt+R)" aria-label="-90° drehen" data-rotate-step="-90"><RotateCcw size={14} /></button>
                  <button type="button" onClick={() => { rotateSelectedInk(90); keepBoardKeys() }} title="Auswahl um 90° nach rechts drehen (Strg+R)" aria-label="90° drehen" data-rotate-step="90"><RotateCw size={14} /></button>
                  <button type="button" onClick={copySelectedInk} title="Auswahl duplizieren (D)" aria-label="Duplizieren"><Copy size={14} /></button>
                  <button type="button" onClick={() => recolorSelectedInk()} title="Auswahl in der aktuellen Stiftfarbe färben (R)" aria-label="Färben"><span className="lw-selection-swatch" style={{ background: penColor }} /></button>
                  <button type="button" className="lw-danger" onClick={deleteSelectedInk} title="Auswahl löschen (Entf)" aria-label="Löschen"><Trash2 size={14} /></button>
                </div>
                </SelectionBar>
              )}
            </div>}
            </div>
            {mathCorrectionSession && <>
              <div
                className="lw-math-correction-scope"
                style={{
                  left: `${mathCorrectionSession.rect.x * 100}%`,
                  top: `${mathCorrectionSession.rect.y * 100}%`,
                  width: `${mathCorrectionSession.rect.width * 100}%`,
                  height: `${mathCorrectionSession.rect.height * 100}%`,
                }}
              />
              {mathCorrectionSession.lines.map((line, index) => {
                const status = mathCorrectionSession.result?.lines[index]?.status ?? 'unchecked'
                return <div
                  key={line.id}
                  className={`lw-math-step-mark is-${status}`}
                  style={{
                    left: `${line.rect.x * 100}%`,
                    top: `${line.rect.y * 100}%`,
                    width: `${line.rect.width * 100}%`,
                    height: `${line.rect.height * 100}%`,
                  }}
                ><span>{index + 1}</span></div>
              })}
              {mathCorrectionErrorRect && <div
                className={`lw-math-error-spot is-${mathCorrectionSession.result?.status ?? 'uncertain'}`}
                style={{
                  left: `${mathCorrectionErrorRect.x * 100}%`,
                  top: `${mathCorrectionErrorRect.y * 100}%`,
                  width: `${mathCorrectionErrorRect.width * 100}%`,
                  height: `${mathCorrectionErrorRect.height * 100}%`,
                }}
              ><span>{mathCorrectionSession.result?.status === 'incorrect' ? 'Fehler hier' : 'Bitte prüfen'}</span></div>}
              <MathCorrectionPopover
                style={{
                  left: `${clamp(mathCorrectionSession.rect.x + mathCorrectionSession.rect.width + 0.012, 0.015, 0.57) * 100}%`,
                  top: `${clamp(mathCorrectionSession.rect.y, 0.02, 0.48) * 100}%`,
                }}
                status={mathCorrectionSession.status}
                error={mathCorrectionSession.error}
                lines={mathCorrectionSession.lines}
                result={mathCorrectionSession.result}
                onLine={updateMathCorrectionLine}
                onRecheck={recheckMathCorrection}
                onReselect={beginMathCorrectionSelection}
                showTraining={knownTrainingSampleCount === 0}
                onTraining={requestTraining}
                onClose={() => { setMathCorrectorEnabled(false); closeMathCorrectionSession(); requestAnimationFrame(() => boardRef.current?.focus({ preventScroll: true })) }}
              />
            </>}
            {mathSolverSelection && <>
              <div
                className="lw-math-selection"
                style={{
                  left: `${mathSolverSelection.rect.x * 100}%`,
                  top: `${mathSolverSelection.rect.y * 100}%`,
                  width: `${mathSolverSelection.rect.width * 100}%`,
                  height: `${mathSolverSelection.rect.height * 100}%`,
                }}
              ><span><Calculator size={11} /> Mathe-Löser</span></div>
              <MathSolverPopover
                style={{
                  left: `${clamp(mathSolverSelection.rect.x, 0.015, 0.61) * 100}%`,
                  top: `${(mathSolverSelection.rect.y + mathSolverSelection.rect.height > 0.68
                    ? Math.max(0.025, mathSolverSelection.rect.y - 0.39)
                    : mathSolverSelection.rect.y + mathSolverSelection.rect.height + 0.012) * 100}%`,
                }}
                status={mathSolverSelection.status}
                error={mathSolverSelection.error}
                confidence={mathSolverSelection.confidence}
                input={mathSolverInput}
                onInput={setMathSolverInput}
                preview={mathSolverPreview}
                validation={mathSolverInspection.error}
                variables={mathSolverInspection.inspection?.variables ?? []}
                variable={mathSolverVariable}
                onVariable={setMathSolverVariable}
                placement={mathSolverPlacement}
                onPlacement={(value) => setMathSolverPlacement(value as MathSolverPlacement)}
                solving={isMathSolving}
                actions={(['step', 'simplify', 'solve', 'expand', 'factor', 'calculate'] as MathSolverAction[]).map((action) => {
                  const inspection = mathSolverInspection.inspection
                  return {
                    action,
                    disabled: !inspection
                      || isMathSolving
                      || (action === 'solve' && !inspection.variables.length)
                      || (action === 'calculate' && (inspection.variables.length > 0 || inspection.isEquation)),
                  }
                })}
                actionLabel={(action) => action === 'solve' && mathSolverInspection.inspection?.variables.length
                  ? `Nach ${mathSolverVariable || mathSolverInspection.inspection.variables[0]} lösen`
                  : mathSolverActionLabel[action]}
                onRun={(action) => void runMathSolverAction(action)}
                showTraining={knownTrainingSampleCount === 0}
                onTraining={requestTraining}
                onClose={() => { closeMathSolverSelection(); requestAnimationFrame(() => boardRef.current?.focus({ preventScroll: true })) }}
              />
            </>}
          </div>
          <div className="lw-canvas-meta">
            <span><i className="lw-pressure-dot" />{settings.pressureEnabled ? 'Druckdynamik aktiv' : 'Konstante Strichbreite'}</span>
            <span>{handwritingCount ? <>{handwritingCount} <span>Handschrift</span></> : ''}{handwritingCount && artCount ? ' · ' : ''}{artCount ? <>{artCount} <span>Zeichnung</span></> : ''}{!inkCount ? 'Noch leer' : ''} · {sourceHeight === SOURCE_HEIGHT && sourceWidth === SOURCE_WIDTH ? 'A4-Seite' : 'Zeichenfläche'}</span>
          </div>
        </div>

        {settings.experimentalHandwritingToText && conversionOpen && (!inline || inputActive) && (inline ? (node: ReactNode) => createPortal(node, document.body) : (node: ReactNode) => node)(
        <aside className={`lw-conversion-panel ${inline ? 'is-viewport-chrome' : ''}`} aria-label="Handschrift konvertieren">
          <div className="lw-conversion-head">
            <span className="lw-spark"><Sparkles size={17} /></span>
            <div><strong>Intelligente Konvertierung</strong><small>{recognitionScope === 'selection' ? `${recognitionStrokesRef.current?.length ?? 0} Striche im ausgewählten Bereich` : 'Ganze Seite'} {aiAsked && (tokens.length > 0 || correction.trim()) ? '· eine Zeile mit AI' : '· vollständig lokal'}</small></div>
            <button type="button" className="lw-draw-icon" aria-label="Konvertierung schließen" onClick={() => { closeConversion(); clearRecognitionScope() }}><X size={17} /></button>
          </div>

          <div className="lw-mode-switch">
            <button type="button" aria-pressed={mode === 'auto'} className={mode === 'auto' ? 'is-active' : ''} onClick={() => changeRecognitionMode('auto')}><ScanSearch size={14} /> Automatisch</button>
            <button type="button" aria-pressed={mode === 'text'} className={mode === 'text' ? 'is-active' : ''} onClick={() => changeRecognitionMode('text')}>Text</button>
            <button type="button" aria-pressed={mode === 'math'} className={mode === 'math' ? 'is-active' : ''} onClick={() => changeRecognitionMode('math')}>Mathematik</button>
          </div>

          {isRecognizing && <div className="lw-conversion-progress" role="status" data-testid="conversion-progress">
            <LoaderCircle className="lw-spin" size={14} />
            <span>{recognitionProgress && recognitionProgress.total > 0
              ? <><b>{recognitionProgress.done}/{recognitionProgress.total}</b> Zeilen gelesen</>
              : <>Seite wird vorbereitet …</>}</span>
            <button type="button" onClick={cancelRecognition}>Abbrechen</button>
          </div>}

          {mode === 'auto' && <div className={`lw-auto-detection ${automaticResult ? 'has-result' : ''}`}>
            <ScanSearch size={16} />
            <span><strong>{automaticResult ? `Automatisch erkannt: ${activeMode === 'math' ? 'Mathematik' : 'Text'}` : 'Automatische Moduserkennung aktiv'}</strong><small>{automaticResult ? `${automaticResult.confidence}% sicher · erkannt durch ${automaticResult.reason}` : (settings.lastRecognitionMode === 'math' ? 'Bei unklaren Eingaben wird der zuletzt erkannte Mathematik-Modus verwendet.' : 'Bei unklaren Eingaben wird der zuletzt erkannte Text-Modus verwendet.')}</small></span>
          </div>}

          {tokens.length > 0 || correction.trim() ? <>
            {tokens.length > 0 && <>
              <div className="lw-confidence-row">
                <span>Gesamtsicherheit</span>
                <div><i style={{ width: `${averageConfidence}%` }} /></div>
                <strong>{averageConfidence}%</strong>
              </div>

              <ConversionTokenStrip tokens={tokens} onPick={updateToken} />
            </>}

            {!isRecognizing && activeMode === 'text' && correction.trim() && <ConversionLeftOut {...conversionLeftOut} onInclude={(include) => void recognize(mode, recognitionStrokesRef.current ?? strokesRef.current, include)} />}

            <label className="lw-correction-field">
              <span>{activeMode === 'math' ? 'LaTeX prüfen oder korrigieren' : 'Text prüfen oder korrigieren'}</span>
              <textarea
                value={correction}
                rows={activeMode === 'math' ? 2 : 4}
                spellCheck={activeMode === 'text'}
                onChange={(event) => setCorrection(event.target.value)}
              />
            </label>

            {!isRecognizing && activeMode === 'text' && aiSettings && inkConversionRef.current && (
              <ConversionAiLine
                conversion={inkConversionRef.current}
                settings={aiSettings}
                sourceWidth={sourceWidth}
                sourceHeight={sourceHeight}
                text={correction}
                onText={setCorrection}
                onSettingsChange={(changes) => onSettingsChange?.(changes)}
                onSent={() => setAiAsked(true)}
              />
            )}

            <div className={`lw-beautiful-preview mode-${activeMode}`}>
              <span className="lw-preview-label">Live-Vorschau</span>
              {activeMode === 'math'
                ? mathPreview
                  ? <div className="lw-math-render" dangerouslySetInnerHTML={{ __html: mathPreview }} />
                  : <span className="lw-preview-empty">Formel eingeben …</span>
                : <p data-i18n-ignore={correction ? true : undefined}>{correction || <span className="lw-preview-empty">Erkannter Text erscheint hier …</span>}</p>}
            </div>

            <button type="button" className="lw-primary-action" disabled={!correction.trim()} onClick={() => void insertConversion()}>
              <Check size={17} /> Als {activeMode === 'math' ? 'Formel' : 'Text'} einfügen
            </button>
          </> : <div className="lw-empty-conversion">
            <Sparkles size={24} />
            <strong>Bereit für deine Handschrift</strong>
            <p>Schreibe einen Satz oder eine vollständige Formel. Brüche, Wurzeln, Indizes sowie Grenzen von ∫ und ∑ werden räumlich gesetzt.</p>
            <button type="button" className="lw-primary-action" onClick={() => { if (isRecognizing) cancelRecognition(); else void recognize(mode, recognitionStrokesRef.current ?? strokesRef.current) }} disabled={!inkCount}>
              {isRecognizing ? <LoaderCircle className="lw-spin" size={17} /> : <Sparkles size={17} />}
              {isRecognizing ? 'Konvertierung abbrechen' : 'Jetzt analysieren'}
            </button>
          </div>}

          {/* About the learned single characters only: never about the ink or the text above, so it stays folded. */}
          <details className="lw-model-card">
            <summary><span className={`lw-model-dot ${resources?.model.length ? 'is-ready' : ''}`} />{knownTrainingSampleCount ? `Gelernte Zeichen: ${knownTrainingSampleCount}` : 'Gelernte Zeichen'}</summary>
            <button type="button" onClick={() => fileInputRef.current?.click()} disabled={isImporting || isResettingTraining}>
              {isImporting ? <LoaderCircle className="lw-spin" size={14} /> : <FileInput size={14} />} Zeichen aus ZIP importieren
            </button>
            <button type="button" onClick={() => void resetTraining()} disabled={isImporting || isResettingTraining || !knownTrainingSampleCount}>
              {isResettingTraining ? <LoaderCircle className="lw-spin" size={14} /> : <Trash2 size={14} />} Alle gelernten Zeichen löschen …
            </button>
            <small>Deine Handschrift auf dem Blatt und der Text bleiben.</small>
          </details>
        </aside>)}
      </div>

      {notice && (!inline || inputActive) && (inline ? (node: ReactNode) => createPortal(node, document.body) : (node: ReactNode) => node)(
      <div className={`lw-draw-notice is-${notice.kind} ${inline ? 'is-viewport-chrome' : ''} ${notice.kind === 'info' && isBriefHint(notice.text) ? 'is-brief' : ''}`} role="status">
        {notice.kind === 'success' ? <Check size={15} /> : notice.kind === 'error' ? <CircleAlert size={15} /> : <Sparkles size={15} />}
        <span>{notice.text}</span>
        <button type="button" aria-label="Hinweis schließen" onClick={() => setNotice(applyInkNoticeOp({ notice, clearAt: null }, { type: 'close' }).notice)}><X size={14} /></button>
      </div>
      )}

      {(() => {
        const fileInput = (
        <input
          ref={fileInputRef}
          type="file"
          accept=".zip,application/zip"
          hidden
          onChange={(event) => { const file = event.target.files?.[0]; if (file) void importTraining(file) }}
        />
        )
        if (inline) return fileInput
        const footer = (
      <footer
        className="lw-draw-footer"
        data-fanotes-drawing-chrome={undefined}
      >
        {inkMode === 'writing' && knownTrainingSampleCount === 0 && <div>
          <button type="button" className="lw-draw-subtle" onClick={requestTraining} disabled={isImporting || isResettingTraining}>
            {isImporting ? <LoaderCircle className="lw-spin" size={15} /> : <Sparkles size={15} />}
            GlyphenWerk öffnen
          </button>
        </div>}
        {fileInput}
        <div className="lw-footer-actions">
          <button type="button" className="lw-draw-subtle" onClick={() => void saveDrawing(true)} disabled={!inkCount || isSaving}>
            <Save size={15} /> Seite als Bild einfügen
          </button>
          <button type="button" className={`lw-draw-subtle ${tool === 'select' ? 'is-active' : ''}`} aria-pressed={tool === 'select'} onClick={toggleLasso} title={LASSO_TITLE}>
            <Lasso size={14} /> Lasso
          </button>
          {sectionsEnabled && inkMode === 'writing' && <button type="button" className={`lw-draw-subtle ${sectionPlacing === 'section' ? 'is-active' : ''}`} aria-pressed={sectionPlacing === 'section'} onClick={() => beginBandPlacement('section')} title="Abschnitt mit Titelzeile einfügen · der Pfeil am Rand klappt den Inhalt ein">
            <ListCollapse size={14} /> Abschnitt
          </button>}
          {sectionsEnabled && inkMode === 'writing' && <button type="button" className={`lw-draw-subtle ${sectionPlacing === 'subsection' ? 'is-active' : ''}`} aria-pressed={sectionPlacing === 'subsection'} onClick={() => beginBandPlacement('subsection')} title="Unterabschnitt in den Abschnitt einfügen · die Breite am rechten Rand ziehen, der Text bleibt stehen">
            <ListTree size={14} /> Unterabschnitt
          </button>}
          {mergeActions(false)}
          {selectionPurpose === 'edit' && selectionRect && !selectionMode && <>
            <button type="button" className="lw-draw-subtle" onClick={copySelectedInk} title="Auswahl duplizieren (D)"><Copy size={14} /> Kopieren</button>
            <button type="button" className="lw-draw-subtle lw-danger" onClick={deleteSelectedInk} title="Auswahl löschen (Entf)"><Trash2 size={14} /> Löschen</button>
          </>}
          {settings.experimentalHandwritingToText && inkMode === 'writing' && <button type="button" className={`lw-draw-subtle ${selectionMode && selectionPurpose === 'conversion' ? 'is-active' : ''}`} onClick={beginSelectionRecognition} disabled={!handwritingCount || isRecognizing} title="Einen frei gewählten Bereich von Handschrift in Text oder Mathematik konvertieren">
            <ScanSearch size={16} /> Bereich konvertieren
          </button>}
          {settings.experimentalHandwritingToText && inkMode === 'writing' && <button type="button" className="lw-convert-action" onClick={isRecognizing ? cancelRecognition : recognizePage} disabled={!handwritingCount} title={isRecognizing ? 'Konvertierung abbrechen' : 'Die gesamte Handschrift-Seite konvertieren'}>
            {isRecognizing ? <LoaderCircle className="lw-spin" size={16} /> : <Sparkles size={16} />}
            {isRecognizing ? 'Konvertierung abbrechen' : 'Seite konvertieren'}
          </button>}
          {inkMode === 'drawing' && <span className="lw-art-footer-note"><Paintbrush size={14} /> Zeichenstriche und Piktogramme werden nicht als Text interpretiert</span>}
        </div>
      </footer>
        )
        return footer
      })()}

      <TextToHandwritingDialog
        open={textToHandwritingOpen}
        samples={resources?.samples ?? []}
        samplesReady={resources !== null || resourcesFailed}
        pageWidth={sourceWidth}
        pageHeight={sourceHeight}
        // Measured only while the dialog is open: this runs on every render of
        // the board, and after a page grow it re-measured every stroke.
        suggestedStartY={textToHandwritingOpen ? Math.max(96, bottomOfStrokes(strokesRef.current, sourceHeight) + 58) : 96}
        color={penColor}
        baseWidth={penWidth}
        pressureEnabled={settings.pressureEnabled}
        paperStyle={paperStyle}
        squareMm={settings.paperSquareMm}
        onClose={() => setTextToHandwritingOpen(false)}
        onInsert={insertSynthesizedHandwriting}
        onRequestTraining={requestTraining}
      />
      {settings.marginTranscript !== false && inputActive && (
        <MarginTranscript
          transcript={marginTranscript}
          onCorrect={(from, to, lineIndex, occurrence) => {
            searchTranscriptRef.current = replaceTranscriptWord(searchTranscriptRef.current, from, to, lineIndex, occurrence)
            setMarginTranscript(searchTranscriptRef.current)
            addPersonalWord(to)
            setDirty(true)
            bumpRevision() // the autosave runs per revision: without it the word waited for the next stroke
          }}
        />
      )}
    </section>
  )
}))

const drawingBoardStyles = `
.lw-ink-sections{position:absolute;inset:0;z-index:3;pointer-events:none}
.lw-drawing-board.is-inline .lw-ink-sections{inset:var(--paper-scroll-room,0px);width:calc(100% - 2 * var(--paper-scroll-room,0px));height:calc(100% - 2 * var(--paper-scroll-room,0px))}
.lw-ink-section-header{position:absolute;left:0;right:0;box-sizing:border-box;border-top:1px solid rgba(var(--accent-rgb),.3);border-bottom:1px solid rgba(var(--accent-rgb),.3);background:linear-gradient(90deg,rgba(var(--accent-rgb),.11),rgba(var(--accent-rgb),.045) 55%,rgba(var(--accent-rgb),.02));pointer-events:none}
/* A zoom restyles everything on the sheet. Bands far from the view skip their buttons, icons and titles until they come near (the boxes have fixed sizes). Not the pen-mode header: its edge grips stick out past it. */
.lw-drawing-board.is-inline:not(.is-input-active) .lw-ink-section-header,.lw-ink-section-title-slot,.lw-ink-section-control{content-visibility:auto}
.lw-ink-section-header.is-subsection{right:auto;border-left:3px solid rgba(var(--accent-rgb),.55);background:linear-gradient(90deg,rgba(var(--accent-rgb),.18),rgba(var(--accent-rgb),.07) 72%,rgba(var(--accent-rgb),.03))}
.lw-ink-section-header.is-collapsed{border-bottom:2px dashed rgba(var(--accent-rgb),.45);background:linear-gradient(90deg,rgba(var(--accent-rgb),.16),rgba(var(--accent-rgb),.06) 55%,rgba(var(--accent-rgb),.03))}
.lw-ink-section-width{position:absolute;top:0;right:-6px;width:14px;height:100%;padding:0;border:0;background:transparent;cursor:ew-resize;pointer-events:auto;touch-action:none}
.lw-ink-section-width.is-left{left:-6px;right:auto}
.lw-ink-section-header.is-merge-armed::before{content:"";position:absolute;inset:0;z-index:1;pointer-events:auto;cursor:pointer}
.lw-ink-section-header.is-merge-armed .lw-ink-section-control{z-index:2}
.lw-ink-section-header.is-merge-picked{box-shadow:inset 0 0 0 2px rgba(var(--accent-rgb),.5)}
.lw-ink-section-header.is-merge-keeper{box-shadow:inset 0 0 0 2px rgba(var(--accent-rgb),.95)}
.lw-ink-section-header.is-merge-armed .lw-ink-section-title{right:70px}
.lw-ink-section-pick{position:absolute;right:40px;top:50%;width:22px;height:22px;display:grid;place-items:center;transform:translateY(-50%);border:1px solid rgba(var(--accent-rgb),.4);border-radius:var(--radius-sm);color:var(--accent,#2a6f97);background:rgba(255,255,255,.96);cursor:pointer;pointer-events:auto}
.lw-ink-section-pick[aria-pressed="true"]{background:rgba(var(--accent-rgb),.18)}
.lw-ink-section-header.is-merge-armed .lw-ink-section-badge{right:74px}
.lw-ink-section-merge-key{position:absolute;right:8px;top:50%;width:28px;height:28px;display:grid;place-items:center;transform:translateY(-50%);border:1px solid rgba(var(--accent-rgb),.45);border-radius:var(--radius-md);color:var(--accent,#2a6f97);background:rgba(255,255,255,.96);cursor:pointer;pointer-events:auto;z-index:3}
.lw-ink-section-merge-key[aria-pressed="true"]{background:rgba(var(--accent-rgb),.18)}
.lw-ink-section-title-slot.is-merge-picked{box-shadow:inset 0 0 0 2px rgba(var(--accent-rgb),.5)}
.lw-ink-section-title-slot.is-merge-keeper{box-shadow:inset 0 0 0 2px rgba(var(--accent-rgb),.95)}
.lw-ink-section-width::after{content:"";position:absolute;top:8px;bottom:8px;left:5px;width:3px;border-radius:2px;background:rgba(var(--accent-rgb),.7)}
.lw-ink-section-edge{position:absolute;width:2px;margin-left:-1px;background:rgba(var(--accent-rgb),.28);pointer-events:none}
.lw-ink-section-rail.is-subsection{left:40px}
.lw-ink-section-toggle{position:absolute;left:14px;top:50%;width:30px;height:30px;display:grid;place-items:center;transform:translateY(-50%);border:1px solid rgba(var(--accent-rgb),.36);border-radius:var(--radius-md);color:var(--accent,#2a6f97);background:rgba(255,255,255,.96);box-shadow:0 2px 8px rgba(0,0,0,.14);cursor:pointer;pointer-events:auto;transition:background var(--dur-1) ease,transform var(--dur-1) ease}
.lw-ink-section-move{position:absolute;left:48px;top:50%;width:22px;height:22px;display:grid;place-items:center;transform:translateY(-50%);padding:0;border:0;border-radius:var(--radius-sm);color:rgba(74,63,176,.72);background:rgba(255,255,255,.92);cursor:grab;pointer-events:auto;touch-action:none}
.lw-ink-section-move:active{cursor:grabbing}
.lw-ink-section-titles .lw-ink-section-move{opacity:.55}
.lw-ink-section-titles .lw-ink-section-move:hover,.lw-ink-section-titles .lw-ink-section-move:focus-visible{opacity:1}
.lw-ink-section-guide.is-drop{z-index:4}
.lw-ink-section-toggle:hover{background:#efeafd}
.lw-ink-section-toggle:active{transform:translateY(-50%) scale(.94)}
.lw-ink-section-placeholder{position:absolute;left:12%;top:50%;transform:translateY(-50%);color:rgba(74,63,176,.34);font:600 22px/1 var(--ui-font,system-ui);letter-spacing:.02em;pointer-events:none;user-select:none}
.lw-ink-section-title{position:absolute;left:78px;right:44px;top:50%;height:34px;transform:translateY(-50%);margin:0;padding:0 2px;border:0;border-radius:var(--radius-sm);background:transparent;color:#252630;font:600 22px/1 var(--ui-font,system-ui);letter-spacing:.02em;outline:none;pointer-events:auto;z-index:2}
.lw-ink-section-header .lw-ink-section-title,.lw-ink-section-title-slot .lw-ink-section-title{font:600 22px/1 var(--ui-font,system-ui)}
.lw-ink-section-title.is-subsection,.lw-ink-section-header .lw-ink-section-title.is-subsection,.lw-ink-section-title-slot .lw-ink-section-title.is-subsection{height:28px;font-size:18px}
.lw-ink-section-title::placeholder{color:rgba(74,63,176,.34)}
.lw-ink-section-title:focus{background:rgba(255,255,255,.55)}
.lw-ink-section-titles{position:absolute;inset:0;z-index:6;pointer-events:none}
.lw-ink-section-title-slot{position:absolute;left:0;overflow:hidden;pointer-events:none}
.lw-ink-section-width-slot{position:absolute;overflow:visible;pointer-events:none;z-index:2}
.lw-ink-section-height-slot{position:absolute;height:0;overflow:visible;pointer-events:none;z-index:2}
.lw-ink-section-height{position:absolute;left:50%;bottom:0;width:96px;height:16px;margin-left:-48px;padding:0;border:0;background:transparent;cursor:ns-resize;pointer-events:auto;touch-action:none;opacity:.55}
.lw-ink-section-height::after{content:"";position:absolute;left:24px;right:24px;bottom:4px;height:4px;border-radius:2px;background:rgba(var(--accent-rgb),.7)}
.lw-ink-section-height:hover,.lw-ink-section-height:focus-visible{opacity:1}
.lw-ink-section-height:focus-visible{outline:2px solid var(--accent,#2a6f97);outline-offset:1px;border-radius:var(--radius-xs)}
.lw-ink-section-badge{position:absolute;right:48px;top:50%;transform:translateY(-50%);padding:3px 9px;border-radius:var(--radius-pill);color:var(--accent,#2a6f97);background:rgba(var(--accent-rgb),.14);font:700 12px/1.3 var(--ui-font,system-ui);white-space:nowrap;pointer-events:none}
.lw-ink-section-remove{position:absolute;right:14px;top:50%;width:22px;height:22px;display:grid;place-items:center;transform:translateY(-50%);border:0;border-radius:var(--radius-sm);color:rgba(74,63,176,.6);background:transparent;cursor:pointer;pointer-events:auto;opacity:.65}
.lw-ink-section-remove:hover{color:#b3261e;background:rgba(220,60,60,.12);opacity:1}
.lw-ink-section-rail{position:absolute;left:28px;width:2px;border-radius:2px;background:linear-gradient(180deg,rgba(var(--accent-rgb),.36),rgba(var(--accent-rgb),.08));pointer-events:none}
.lw-ink-section-guide{position:absolute;left:0;right:0;height:0;border-top:2px dashed var(--accent,#2a6f97);pointer-events:none;transition:opacity var(--dur-1) ease}
.lw-ink-section-guide span{position:absolute;left:14px;top:4px;padding:2px 7px;border-radius:var(--radius-sm);color:#fff;background:var(--accent,#2a6f97);font:700 12px/1.3 var(--ui-font,system-ui);white-space:nowrap}
.lw-ink-sections .lw-selection-hint{top:18px}
.lw-drawing-board.is-inline:not(.is-input-active) .lw-ink-section-toggle,.lw-drawing-board.is-inline:not(.is-input-active) .lw-ink-section-remove,.lw-drawing-board.is-inline:not(.is-input-active) .lw-ink-section-width,.lw-drawing-board.is-inline:not(.is-input-active) .lw-ink-section-move{opacity:.5;box-shadow:none}
.lw-drawing-board{--draw-accent:var(--accent,#2a6f97);--draw-border:var(--border-strong,color-mix(in srgb,var(--text,#e9e9ef) 20%,transparent));display:flex;flex-direction:column;min-width:0;height:100%;overflow:hidden;color:var(--text,#e9e9ef);background:linear-gradient(145deg,color-mix(in srgb,var(--background-secondary) 96%,var(--draw-accent) 4%),var(--background));font:500 13px/1.4 var(--ui-font,Inter,system-ui,sans-serif)}
.lw-drawing-board *{box-sizing:border-box}.lw-drawing-board button,.lw-drawing-board select,.lw-drawing-board textarea,.lw-drawing-board input{font:inherit}.lw-drawing-board button{color:inherit}.lw-draw-header{height:58px;flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;padding:0 16px;border-bottom:1px solid var(--draw-border);background:color-mix(in srgb,var(--background-secondary) 88%,transparent)}
.lw-draw-title,.lw-draw-header-actions,.lw-draw-toolgroup,.lw-draw-footer,.lw-footer-actions,.lw-conversion-head,.lw-confidence-row{display:flex;align-items:center}.lw-draw-title{gap:10px;min-width:0}.lw-draw-title-icon,.lw-spark{display:grid;place-items:center;color:var(--on-accent,#11131a);background:var(--draw-accent);box-shadow:0 6px 20px color-mix(in srgb,var(--draw-accent) 28%,transparent)}.lw-draw-title-icon{width:32px;height:32px;border-radius:var(--radius-card)}.lw-draw-title>span:last-child{display:flex;min-width:0;flex-direction:column}.lw-draw-title strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}.lw-draw-title small,.lw-conversion-head small,.lw-model-card small{font-size: 12px;color:var(--text-muted,#9292a0)}.lw-draw-header-actions{gap:7px}
.lw-draw-toolbar{min-height:58px;flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:9px 14px;border-bottom:1px solid var(--draw-border);overflow-x:auto;background:color-mix(in srgb,var(--background) 74%,transparent)}.lw-draw-toolgroup{gap:4px}.lw-segmented{padding:3px;border:1px solid var(--draw-border);border-radius:var(--radius-card);background:color-mix(in srgb,var(--background-secondary) 82%,transparent)}.lw-segmented button,.lw-mode-switch button{display:flex;align-items:center;justify-content:center;gap:6px;border:0;border-radius:var(--radius-md);background:transparent;color:var(--text-muted,#9999a7);cursor:pointer}.lw-segmented button{height:30px;padding:0 10px}.lw-segmented button.is-active,.lw-mode-switch button.is-active{color:var(--text,#fff);background:color-mix(in srgb,var(--draw-accent) 22%,var(--background-secondary));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--draw-accent) 36%,transparent)}
.lw-colors{display:flex;align-items:center;gap:3px;padding:0 2px}.lw-colors>button,.lw-color-custom{position:relative;width:18px;height:18px;flex:none;border-radius:50%;border:2px solid transparent;background:var(--ink-color);cursor:pointer}.lw-colors>button.is-active{border-color:var(--text,#fff);box-shadow:0 0 0 2px color-mix(in srgb,var(--ink-color) 50%,transparent)}.lw-color-custom{display:block;overflow:hidden;border:0;background:conic-gradient(from 0deg in hsl longer hue,#ff2d2d 0deg,#ff2d2d 360deg);box-shadow:inset 0 0 0 1px rgba(15,18,28,.28)}.lw-color-custom input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}.lw-color-custom span{position:absolute;inset:4px;border-radius:50%}
.lw-draw-range{display:grid;grid-template-columns:auto minmax(64px,105px) 42px;align-items:center;gap:7px;color:var(--text-muted,#9999a7);white-space:nowrap}.lw-draw-range input{accent-color:var(--draw-accent);width:100%}.lw-draw-range output{text-align:right;font-size: 12px;font-variant-numeric:tabular-nums}.lw-paper-select{position:relative;display:flex;align-items:center}.lw-paper-select select{height:34px;appearance:none;padding:0 30px 0 10px;border:1px solid var(--draw-border);border-radius:var(--radius-card);color:var(--text,#fff);background:var(--background-secondary);outline:none}.lw-paper-select svg{position:absolute;right:9px;pointer-events:none;color:var(--text-muted,#999)}.lw-view-controls{gap:2px;padding:2px;border:1px solid var(--draw-border);border-radius:var(--radius-card);background:color-mix(in srgb,var(--background-secondary) 82%,transparent)}.lw-view-reset{min-width:64px;height:30px;padding:0 8px;font-size: 12px;font-variant-numeric:tabular-nums}.lw-history{margin-left:auto}.lw-selection-actions{position:absolute;left:0;top:calc(100% + 8px);display:flex;gap:2px;padding:3px;border:1px solid var(--draw-border);border-radius:var(--radius-card);background:var(--panel-strong,var(--background-secondary));box-shadow:var(--shadow,0 4px 14px rgba(0,0,0,.25));pointer-events:auto;z-index:3}.lw-selection-actions button{display:grid;place-items:center;width:30px;height:30px;border:0;border-radius:var(--radius-md);background:transparent;color:var(--text,#fff);cursor:pointer}.lw-selection-actions button:hover{background:color-mix(in srgb,var(--draw-accent) 18%,transparent)}.lw-selection-actions .lw-danger{color:#d74769}.lw-selection-swatch{width:16px;height:16px;border-radius:50%;border:1px solid var(--border-strong,#888)}.lw-drawing-board:focus{outline:none}.lw-drawing-board:focus-visible{box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--draw-accent) 55%,transparent)}
.lw-pen-strip{display:flex;align-items:center;gap:6px;min-width:0;height:28px;max-height:28px}.lw-pen-strip-brushes,.lw-pen-strip-symbols,.lw-pen-strip-inks{display:flex;align-items:center;gap:2px;min-width:0;overflow:auto hidden;scrollbar-width:none}.lw-pen-strip-symbols{max-width:168px}.lw-pen-strip-brushes button,.lw-pen-strip-symbols button,.lw-pen-strip-inks button{width:22px;height:22px;flex:none;display:grid;place-items:center;padding:0;border:1px solid transparent;border-radius:var(--radius-sm);background:transparent;color:var(--text-muted,#999);cursor:pointer}.lw-pen-strip-brushes button.is-active,.lw-pen-strip-symbols button.is-active,.lw-pen-strip-inks button.is-active{border-color:color-mix(in srgb,var(--draw-accent) 48%,var(--draw-border));color:var(--text,#fff);background:color-mix(in srgb,var(--draw-accent) 14%,transparent)}.lw-pen-strip-inks button{border-radius:50%;background:var(--art-ink)}.lw-pen-strip-brushes .lw-art-brush-preview{width:14px;height:8px}.lw-pen-strip-brushes .lw-art-brush-preview i{width:12px}
.lw-art-studio{position:relative;z-index:13;flex:0 0 auto;margin:10px 14px 0;padding:11px;border:1px solid color-mix(in srgb,var(--draw-accent) 36%,var(--draw-border));border-radius:var(--radius-panel);background:linear-gradient(145deg,color-mix(in srgb,var(--background-secondary) 96%,var(--draw-accent) 4%),color-mix(in srgb,var(--background) 94%,transparent));box-shadow:0 22px 65px rgba(0,0,0,.24),inset 0 1px rgba(255,255,255,.035);animation:lw-art-studio-in var(--dur-3) cubic-bezier(.2,.8,.2,1)}.lw-art-studio>header{display:flex;align-items:center;gap:8px;margin-bottom:9px}.lw-art-studio>header>span{width:29px;height:29px;display:grid;place-items:center;border-radius:var(--radius-card);color:var(--on-accent,#111);background:var(--draw-accent)}.lw-art-studio>header>div{display:flex;min-width:0;flex:1;flex-direction:column}.lw-art-studio>header strong{font-size: 12px}.lw-art-studio>header small{color:var(--text-muted,#999);font-size: 12px}.lw-art-studio-body{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr) minmax(160px,.64fr);gap:10px}.lw-art-studio-body>section{min-width:0;padding:9px;border:1px solid var(--draw-border);border-radius:var(--radius-panel);background:color-mix(in srgb,var(--background) 43%,transparent)}.lw-art-section-head{height:23px;display:flex;align-items:flex-start;justify-content:space-between;gap:8px}.lw-art-section-head strong{font-size: 12px}.lw-art-section-head span{overflow:hidden;color:var(--text-muted,#999);font-size: 12px;text-overflow:ellipsis;white-space:nowrap}.lw-art-brushes{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px}.lw-art-brushes>button{min-width:0;height:49px;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:3px;padding:3px;border:1px solid transparent;border-radius:var(--radius-md);color:var(--text-muted,#999);background:transparent;cursor:pointer}.lw-art-brushes>button:hover{background:color-mix(in srgb,var(--text,#fff) 6%,transparent)}.lw-art-brushes>button.is-active{border-color:color-mix(in srgb,var(--draw-accent) 48%,var(--draw-border));color:var(--text,#fff);background:color-mix(in srgb,var(--draw-accent) 12%,transparent)}.lw-art-brushes small{max-width:100%;overflow:hidden;font-size: 12px;text-overflow:ellipsis;white-space:nowrap}.lw-art-brush-preview{position:relative;width:42px;height:16px;display:grid;place-items:center;overflow:hidden}.lw-art-brush-preview i{display:block;width:37px;height:3px;border-radius:var(--radius-pill);background:currentColor;transform:rotate(-5deg)}.lw-art-brush-preview.is-fineliner i{height:2px}.lw-art-brush-preview.is-pencil i{height:2px;opacity:.65;background:repeating-linear-gradient(90deg,currentColor 0 3px,transparent 3px 4px)}.lw-art-brush-preview.is-marker i{height:6px;border-radius:2px;opacity:.88}.lw-art-brush-preview.is-paintbrush i{height:7px;border-radius:90% 15% 80% 20%;transform:rotate(-5deg) scaleX(1.02)}.lw-art-brush-preview.is-calligraphy i{height:7px;border-radius:1px;transform:rotate(-5deg) skewX(-28deg)}.lw-art-brush-preview.is-highlighter i{height:9px;border-radius:2px;opacity:.35}.lw-art-brush-preview.is-watercolor i{height:10px;opacity:.28;filter:blur(.45px);box-shadow:0 -2px currentColor,0 2px currentColor}.lw-art-brush-preview.is-spray i{height:13px;opacity:.75;background:radial-gradient(circle,currentColor 0 1px,transparent 1.3px) 0 0/5px 5px;transform:rotate(-5deg)}
.lw-art-solid-colors{display:flex;flex-wrap:wrap;gap:5px}.lw-art-solid-colors>button,.lw-art-custom-color{position:relative;width:20px;height:20px;flex:0 0 auto;border:2px solid color-mix(in srgb,var(--text,#fff) 8%,transparent);border-radius:var(--radius-md);background:var(--art-ink);cursor:pointer}.lw-art-solid-colors>button.is-active{border-color:var(--text,#fff);box-shadow:0 0 0 2px color-mix(in srgb,var(--art-ink) 40%,transparent)}.lw-art-custom-color{display:block;overflow:hidden;border:0;background:conic-gradient(from 0deg in hsl longer hue,#ff2d2d 0deg,#ff2d2d 360deg);box-shadow:inset 0 0 0 1px rgba(15,18,28,.28)}.lw-art-custom-color input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}.lw-art-custom-color span{position:absolute;inset:4px;border-radius:var(--radius-xs)}.lw-art-special-inks{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;margin-top:7px}.lw-art-special-inks>button{height:34px;display:flex;min-width:0;align-items:stretch;justify-content:center;flex-direction:column;gap:2px;padding:3px 4px;border:1px solid var(--draw-border);border-radius:var(--radius-md);color:var(--text-muted,#999);background:transparent;cursor:pointer}.lw-art-special-inks>button:hover{background:color-mix(in srgb,var(--text,#fff) 5%,transparent)}.lw-art-special-inks>button.is-active{border-color:color-mix(in srgb,var(--draw-accent) 60%,var(--draw-border));color:var(--text,#fff);background:color-mix(in srgb,var(--draw-accent) 9%,transparent)}.lw-art-special-inks i{width:100%;height:12px;flex:0 0 auto;border-radius:var(--radius-xs);background:var(--art-ink);box-shadow:inset 0 1px rgba(255,255,255,.25)}.lw-art-special-inks span{overflow:hidden;font-size: 12px;line-height:1;text-align:center;text-overflow:ellipsis;white-space:nowrap}.lw-art-control-section{display:flex;flex-direction:column;gap:7px}.lw-art-control-section>label{display:grid;grid-template-columns:minmax(65px,1fr) minmax(60px,1fr) 30px;align-items:center;gap:5px}.lw-art-control-section label>span{display:flex;min-width:0;flex-direction:column}.lw-art-control-section label strong{font-size: 12px}.lw-art-control-section label small{overflow:hidden;color:var(--text-muted,#999);font-size: 12px;text-overflow:ellipsis;white-space:nowrap}.lw-art-control-section input{width:100%;accent-color:var(--draw-accent)}.lw-art-control-section output{color:var(--text-muted,#999);font-size: 12px;text-align:right;font-variant-numeric:tabular-nums}.lw-art-current-stroke{min-height:35px;display:flex;align-items:center;gap:7px;margin-top:auto;padding:4px 6px;border-radius:var(--radius-md);background:color-mix(in srgb,var(--text,#fff) 4%,transparent)}.lw-art-current-stroke>span{height:var(--art-width);max-height:20px;min-height:2px;flex:1;border-radius:var(--radius-pill);background:var(--art-ink);opacity:var(--art-opacity)}.lw-art-current-stroke small{color:var(--text-muted,#999);font-size: 12px;white-space:nowrap}.lw-art-footer-note{display:inline-flex;align-items:center;gap:6px;padding:0 7px;color:var(--text-muted,#999);font-size: 12px}.lw-tablet-canvas.tool-art{cursor:crosshair}@keyframes lw-art-studio-in{from{opacity:0;transform:translateY(-7px) scale(.99)}}
.lw-draw-icon,.lw-draw-subtle,.lw-primary-action,.lw-convert-action,.lw-model-card button{border:0;cursor:pointer;transition:transform var(--dur-2) ease,background var(--dur-2) ease,opacity var(--dur-2) ease}.lw-draw-icon{display:grid;place-items:center;width:32px;height:32px;border-radius:var(--radius-md);background:transparent}.lw-draw-icon.is-active{color:var(--text,#fff);background:color-mix(in srgb,var(--draw-accent) 22%,transparent)}.lw-draw-icon:hover:not(:disabled){background:color-mix(in srgb,var(--text,#fff) 8%,transparent)}.lw-draw-icon.lw-danger:hover:not(:disabled){color:var(--danger,#d94b63);background:color-mix(in srgb,var(--danger,#d94b63) 10%,transparent)}.lw-drawing-board button:disabled{opacity:.5;cursor:not-allowed}.lw-draw-subtle{display:flex;align-items:center;justify-content:center;gap:7px;height:32px;padding:0 10px;border-radius:var(--radius-md);background:color-mix(in srgb,var(--text,#fff) 6%,transparent)}.lw-draw-subtle:hover:not(:disabled){background:color-mix(in srgb,var(--text,#fff) 10%,transparent)}.lw-draw-subtle.is-active{color:var(--text,#fff);background:color-mix(in srgb,var(--draw-accent) 22%,var(--background-secondary));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--draw-accent) 38%,transparent)}
.lw-draw-workspace{position:relative;display:grid;grid-template-columns:minmax(0,1fr);flex:1;min-height:0;padding:18px;gap:14px}.lw-draw-workspace.has-conversion{grid-template-columns:minmax(0,1fr) minmax(300px,370px)}.lw-canvas-shell{position:relative;display:flex;min-width:0;min-height:0;flex-direction:column;padding:10px 10px 7px;border:1px solid var(--draw-border);border-radius:var(--radius-panel);background:color-mix(in srgb,var(--background-secondary) 84%,transparent);box-shadow:0 20px 55px rgba(0,0,0,.16)}.lw-canvas-glow{position:absolute;inset:-1px;border-radius:inherit;pointer-events:none;background:radial-gradient(circle at 15% 0,color-mix(in srgb,var(--draw-accent) 10%,transparent),transparent 36%)}.lw-canvas-surface{position:relative;z-index:1;flex:0 0 auto;min-width:220px;min-height:300px;aspect-ratio:210/297;margin:auto;overflow:hidden;border-radius:var(--radius-md);background:#fbfcff;box-shadow:0 8px 32px rgba(0,0,0,.2),inset 0 0 0 1px rgba(30,42,65,.08);will-change:transform;touch-action:none}.lw-tablet-canvas{position:absolute;inset:0;display:block;width:100%;height:100%;outline:none;touch-action:none;user-select:none;-webkit-user-select:none;image-rendering:auto}
.lw-drafting-layer{position:absolute;inset:0;z-index:6;width:100%;height:100%;overflow:visible;pointer-events:none;touch-action:none;--lw-draft-chrome:1;
--d-accent:var(--accent,#2a6f97);--d-on-accent:#fff;--d-body:#f6f8fb;--d-body-glass:rgba(244,247,251,.8);--d-rim:rgba(24,32,46,.3);--d-band:color-mix(in srgb,var(--d-accent) 13%,transparent);
--d-ink:#141b28;--d-ink-soft:#4f5a6d;--d-ink-faint:rgba(20,27,40,.26);--d-surface:#fff;--d-shadow:rgba(16,24,40,.2)}
/* Black paper (OLED): the tools turn into smoked glass with light print. */
.theme-oled .lw-drafting-layer{--d-accent:color-mix(in srgb,var(--accent,#2a6f97) 62%,#fff);--d-on-accent:#0b0f16;--d-body:#1c222c;--d-body-glass:rgba(30,36,47,.82);--d-rim:rgba(255,255,255,.22);--d-band:color-mix(in srgb,var(--d-accent) 20%,transparent);
--d-ink:#eef2f8;--d-ink-soft:#aab4c5;--d-ink-faint:rgba(238,242,248,.24);--d-surface:#262d39;--d-shadow:rgba(0,0,0,.6)}
.lw-drafting-body{fill:var(--d-body);stroke:var(--d-rim);stroke-width:calc(1px * var(--lw-draft-chrome));cursor:grab;pointer-events:auto;filter:drop-shadow(0 1px 1.5px var(--d-shadow)) drop-shadow(0 4px 10px color-mix(in srgb,var(--d-shadow) 45%,transparent))}
.lw-drafting-layer.is-translucent .lw-drafting-body{fill:var(--d-body-glass)}
.lw-drafting-tool.is-pinned .lw-drafting-body{cursor:default}
.lw-drafting-band{fill:var(--d-band);pointer-events:none}
.lw-drafting-window{fill:#f7f9fc;stroke:#5b6578;stroke-width:.8;pointer-events:none}
.lw-drafting-edge{fill:none;stroke:var(--d-accent);stroke-width:calc(2px * var(--lw-draft-chrome));stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
.lw-drafting-tick{stroke:var(--d-ink-soft);stroke-width:calc(.7px * var(--lw-draft-chrome));pointer-events:none}
.lw-drafting-tick.is-mid{stroke:var(--d-ink);stroke-width:calc(.9px * var(--lw-draft-chrome))}
.lw-drafting-tick.is-major{stroke:var(--d-ink);stroke-width:calc(1.25px * var(--lw-draft-chrome))}
.lw-drafting-tick.is-right,.lw-drafting-tick.is-zero{stroke:var(--d-accent);stroke-width:calc(1.6px * var(--lw-draft-chrome))}
.lw-drafting-label{fill:var(--d-ink);font:650 12px/1 var(--ui-font,system-ui);text-anchor:middle;font-variant-numeric:tabular-nums;pointer-events:none}
/* On the Geodreieck the numbers cross arcs and parallels: a halo in the body colour keeps them clean. */
.lw-drafting-print .lw-drafting-label{stroke:var(--d-body);stroke-width:calc(2.6px * var(--lw-draft-chrome));stroke-linejoin:round;paint-order:stroke}
.lw-drafting-label.is-zero,.lw-drafting-label.is-key{fill:var(--d-accent);font-weight:750}
.lw-drafting-label.is-inner{fill:var(--d-ink-soft);font-weight:550}
.lw-drafting-label.is-faint{fill:var(--d-ink-soft);font-weight:550}
.lw-drafting-unit{fill:var(--d-ink-soft);font:600 12px/1 var(--ui-font,system-ui);text-anchor:end;pointer-events:none}
.lw-drafting-protractor{fill:none;stroke:var(--d-ink);stroke-width:calc(.9px * var(--lw-draft-chrome));pointer-events:none}
.lw-drafting-protractor.is-inner{stroke:var(--d-ink-soft)}
.lw-drafting-midline{stroke:var(--d-ink-soft);stroke-width:calc(.9px * var(--lw-draft-chrome));stroke-dasharray:4 3;pointer-events:none}
.lw-drafting-parallel{stroke:var(--d-ink-faint);stroke-width:calc(.7px * var(--lw-draft-chrome));pointer-events:none}
.lw-drafting-parallel.is-major{stroke:color-mix(in srgb,var(--d-ink-soft) 70%,transparent);stroke-width:calc(.8px * var(--lw-draft-chrome))}
.lw-drafting-chip{pointer-events:none}
.lw-drafting-chip-bg{fill:var(--d-surface);stroke:var(--d-rim);stroke-width:1;filter:drop-shadow(0 1px 1.5px var(--d-shadow))}
.lw-drafting-chip-text{font:700 12px/1 var(--ui-font,system-ui);text-anchor:middle;font-variant-numeric:tabular-nums}
.lw-drafting-chip-text .is-angle{fill:var(--d-accent);font-weight:750}
.lw-drafting-chip-text .is-detail{fill:var(--d-ink-soft);font-weight:600}
.lw-drafting-rotate{fill:var(--d-accent);stroke:var(--d-surface);stroke-width:1.5;cursor:alias;pointer-events:auto;filter:drop-shadow(0 1px 1.5px var(--d-shadow))}
.lw-drafting-rotate-icon{fill:none;stroke:var(--d-on-accent);stroke-width:4.4;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
.lw-drafting-length{cursor:ew-resize;pointer-events:auto}
.lw-drafting-width{cursor:ns-resize;pointer-events:auto}
.lw-drafting-length-bg{fill:var(--d-surface);stroke:var(--d-accent);stroke-width:1.5;filter:drop-shadow(0 1px 1.5px var(--d-shadow))}
.lw-drafting-length-icon{fill:none;stroke:var(--d-accent);stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
.lw-drafting-pin{pointer-events:none}
.lw-drafting-pin-bg{fill:#c45b2d;stroke:#fff;stroke-width:1.2}
.lw-drafting-pin-icon{fill:#fff}
.lw-drafting-centre-mark{fill:none;stroke:var(--d-accent);stroke-width:calc(1.2px * var(--lw-draft-chrome));opacity:.7;pointer-events:none}
.lw-drafting-compass-arc{fill:none;stroke:var(--d-accent);stroke-width:calc(2.6px * var(--lw-u,1));stroke-linecap:round;pointer-events:none}
.lw-drafting-compass-arc.is-halo{stroke:var(--d-surface);stroke-width:calc(6px * var(--lw-u,1));opacity:.85}
.lw-drafting-compass-ray{stroke:var(--d-accent);stroke-width:calc(1.4px * var(--lw-u,1));stroke-dasharray:calc(3px * var(--lw-u,1)) calc(4px * var(--lw-u,1));opacity:.85;pointer-events:none}
.lw-drafting-compass-start{fill:var(--d-surface);stroke:var(--d-accent);stroke-width:calc(1.6px * var(--lw-u,1));pointer-events:none}
.lw-compass-sweep{pointer-events:none}
.lw-compass-angle{fill:none;stroke:var(--d-accent);stroke-width:calc(1.8px * var(--lw-u,1));stroke-linecap:round}
.lw-compass-sweep-pill rect{fill:var(--d-accent);filter:drop-shadow(0 1px 1.5px var(--d-shadow))}
.lw-compass-sweep-pill text{fill:var(--d-on-accent);font:700 12px/1 var(--ui-font,system-ui);text-anchor:middle;font-variant-numeric:tabular-nums}
.lw-compass-band{fill:none;stroke:var(--d-accent);opacity:.1;pointer-events:none}
.theme-oled .lw-compass-band{opacity:.2}
.lw-compass-line{fill:none;stroke:var(--d-accent);stroke-width:calc(1px * var(--lw-u,1));opacity:.45;pointer-events:none}
.lw-compass-tick{fill:none;stroke:var(--d-ink-soft);stroke-width:calc(1px * var(--lw-u,1));stroke-linecap:round;opacity:.55;pointer-events:none}
.lw-compass-tick.is-major{stroke:var(--d-ink);stroke-width:calc(1.6px * var(--lw-u,1));opacity:.7}
.lw-compass-centre{fill:var(--d-accent);stroke:var(--d-surface);stroke-width:calc(2px * var(--lw-u,1));pointer-events:none;filter:drop-shadow(0 1px 1.5px var(--d-shadow))}
.lw-compass-handle-ring{fill:var(--d-surface);stroke:var(--d-accent);stroke-width:calc(2.6px * var(--lw-u,1));pointer-events:none;filter:drop-shadow(0 1px 1.5px var(--d-shadow))}
.lw-compass-handle-dot{fill:var(--d-accent);pointer-events:none}
.lw-compass-ring-hit{fill:none;stroke:transparent;pointer-events:stroke;cursor:crosshair}
.lw-compass-hit{fill:transparent;stroke:none;pointer-events:all;cursor:grab}
.lw-compass-handle .lw-compass-hit{cursor:nwse-resize}
.lw-drafting-tool.is-pinned .lw-compass-centre~.lw-compass-hit{cursor:default}
.lw-compass-readout{cursor:grab;pointer-events:auto}
.lw-compass-chip{fill:var(--d-surface);stroke:var(--d-rim);stroke-width:1;filter:drop-shadow(0 1px 1.5px var(--d-shadow))}
.lw-compass-chip-text{fill:var(--d-accent);font:700 12px/1 var(--ui-font,system-ui);text-anchor:middle;font-variant-numeric:tabular-nums;pointer-events:none}
.lw-compass-input{box-sizing:border-box;width:100%;height:100%;margin:0;padding:0 8px;font:700 14px/1 var(--ui-font,system-ui);font-variant-numeric:tabular-nums;text-align:center;color:var(--d-ink);background:var(--d-surface);border:2px solid var(--d-accent);border-radius:var(--radius-card);outline:none;pointer-events:auto;user-select:text}
.lw-compass-hint{pointer-events:none}
.lw-compass-hint-ring{fill:color-mix(in srgb,var(--d-accent) 18%,transparent);stroke:var(--d-accent);stroke-width:2}
.lw-compass-hint-dot{fill:var(--d-accent)}
.lw-compass-hint-text{fill:var(--d-ink);stroke:var(--d-surface);stroke-width:3;paint-order:stroke;font:700 12px/1 var(--ui-font,system-ui)}
.lw-drafting-action .lw-compass-hit{cursor:pointer}
.lw-drafting-action{cursor:pointer;pointer-events:auto}
.lw-drafting-action-bg{fill:#3a6ee8;stroke:#fff;stroke-width:1.2}
.lw-drafting-action.is-locked .lw-drafting-action-bg{fill:#c45b2d}
.lw-drafting-action.is-circle .lw-drafting-action-bg{fill:#1e6fd6}
.lw-drafting-action-icon{fill:#fff;pointer-events:none}
.lw-drafting-action-icon-stroke{fill:none;stroke:#fff;stroke-width:1.4;stroke-linejoin:round;pointer-events:none}
.lw-drafting-action-icon-ring{fill:none;stroke:#fff;stroke-width:1.6;pointer-events:none}
:is(.is-ruler,.is-setsquare) .lw-drafting-action-bg{fill:var(--d-surface);stroke:var(--d-rim);stroke-width:1;filter:drop-shadow(0 1px 1.5px var(--d-shadow))}
:is(.is-ruler,.is-setsquare) .lw-drafting-action-icon-stroke{stroke:var(--d-ink)}
:is(.is-ruler,.is-setsquare) .lw-drafting-action-dot{fill:var(--d-ink)}
:is(.is-ruler,.is-setsquare) .lw-drafting-action.is-on .lw-drafting-action-bg{fill:var(--d-accent);stroke:var(--d-surface)}
:is(.is-ruler,.is-setsquare) .lw-drafting-action.is-on :is(.lw-drafting-action-icon-stroke){stroke:var(--d-on-accent)}
:is(.is-ruler,.is-setsquare) .lw-drafting-action.is-on .lw-drafting-action-dot{fill:var(--d-on-accent)}
.lw-drafting-action.is-on .lw-drafting-action-bg{fill:var(--d-accent)}
.lw-drafting-action-dot{fill:#fff;stroke:none;pointer-events:none}
.lw-drafting-refline{stroke:var(--d-accent);stroke-width:1.2;stroke-dasharray:7 5;opacity:.8;pointer-events:none}
.lw-drafting-offset{cursor:pointer;pointer-events:auto}
.lw-drafting-offset-bg{fill:var(--d-accent);stroke:var(--d-surface);stroke-width:1.5;filter:drop-shadow(0 1px 1.5px var(--d-shadow))}
.lw-drafting-offset-text{fill:var(--d-on-accent);font:700 12px/1 var(--ui-font,system-ui);text-anchor:middle;font-variant-numeric:tabular-nums;pointer-events:none}
.lw-drafting-mark{pointer-events:none}
.lw-drafting-mark-ring{fill:rgba(255,255,255,.55);stroke:#c45b2d;stroke-width:2}
.lw-drafting-mark-cross{fill:none;stroke:#c45b2d;stroke-width:1.4;stroke-linecap:round}
.lw-drafting-mark-label{fill:#c45b2d;stroke:#fff;stroke-width:3;paint-order:stroke;font:800 13px/1 var(--ui-font,system-ui)}
.lw-drafting-layer.is-picking *{pointer-events:none!important}
.lw-drawing-board.is-picking-points .lw-tablet-canvas,.lw-drawing-board.is-picking-points .lw-canvas-surface{cursor:crosshair!important}
.lw-drafting-pick-hint{position:absolute;z-index:14;top:18px;left:50%;display:flex;align-items:center;gap:7px;padding:7px 11px;transform:translateX(-50%);border:1px solid rgba(var(--accent-rgb),.4);border-radius:var(--radius-card);color:var(--text,#1d2433);background:var(--panel,rgba(255,255,255,.95));box-shadow:var(--shadow,0 8px 24px rgba(0,0,0,.18));font:700 12px/1.2 var(--ui-font,system-ui);pointer-events:none;white-space:nowrap}
.lw-drafting-pick-hint.is-warn{border-color:#c45b2d}
.lw-drafting-readout{pointer-events:none}
.lw-drafting-readout-bg{fill:var(--d-accent);stroke:var(--d-surface);stroke-width:1.5;filter:drop-shadow(0 1px 1.5px var(--d-shadow))}
.lw-drafting-readout-text{fill:var(--d-on-accent);font:700 12px/1 var(--ui-font,system-ui);text-anchor:middle;font-variant-numeric:tabular-nums}
.lw-figure-library{position:relative;z-index:13;flex:0 0 auto;display:flex;flex-direction:column;gap:8px;margin:10px 14px 0;padding:10px;width:min(360px,calc(100% - 28px));max-height:calc(100vh - 170px);overflow:auto;border:1px solid color-mix(in srgb,var(--draw-accent) 36%,var(--draw-border));border-radius:var(--radius-panel);background:linear-gradient(145deg,color-mix(in srgb,var(--background-secondary) 96%,var(--draw-accent) 4%),color-mix(in srgb,var(--background) 94%,transparent));box-shadow:0 22px 65px rgba(0,0,0,.24);color:var(--text,#fff);font-size:12px}
.lw-figure-library.is-viewport-chrome{--draw-accent:var(--accent,#2a6f97);--draw-border:var(--border-strong,color-mix(in srgb,var(--text,#e9e9ef) 20%,transparent));position:fixed;z-index:79;top:78px;left:14px;right:auto;width:min(360px,calc(100vw - 28px));margin:0;background:color-mix(in srgb,var(--background-secondary) 95%,transparent);backdrop-filter:blur(18px);pointer-events:auto}
.lw-figure-library-head{display:flex;align-items:center;gap:8px}
.lw-figure-library-head>span{width:28px;height:28px;display:grid;place-items:center;border-radius:var(--radius-card);color:var(--on-accent,#111);background:var(--draw-accent)}
.lw-figure-library-head>div{display:flex;min-width:0;flex:1;flex-direction:column;gap:2px}
.lw-figure-library-head strong{font-size:12px}
.lw-figure-library-head small{color:var(--text-muted,#999);font-size:11px;line-height:1.35}
.lw-figure-groups{display:flex;gap:4px}
.lw-figure-groups button{height:24px;padding:0 10px;border:1px solid transparent;border-radius:var(--radius-md);background:transparent;color:var(--text-muted,#999);font:700 12px/1 var(--ui-font,system-ui);cursor:pointer}
.lw-figure-groups button.is-active{color:var(--text,#fff);background:color-mix(in srgb,var(--draw-accent,#6af) 18%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--draw-accent,#6af) 45%,transparent)}
.lw-figure-grid{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:4px}
.lw-figure-grid button{display:flex;flex-direction:column;align-items:center;gap:2px;min-width:0;height:auto;padding:4px 2px 3px;border:0;border-radius:var(--radius-md);background:transparent;color:var(--text,#fff);cursor:pointer}
.lw-figure-grid button.is-active{background:color-mix(in srgb,var(--draw-accent,#6af) 18%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--draw-accent,#6af) 45%,transparent)}
.lw-figure-grid svg{width:28px;height:28px;display:block}
.lw-figure-grid small{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:9px;line-height:1.2;color:var(--text-muted,#aaa)}
.lw-figure-controls{display:flex;flex-direction:column;gap:6px}
.lw-figure-controls label{display:grid;grid-template-columns:78px minmax(0,1fr) 46px;align-items:center;gap:6px}
.lw-figure-controls input[type=range]{width:100%;min-width:0}
.lw-figure-controls output{text-align:right;font-variant-numeric:tabular-nums;color:var(--text-muted,#aaa)}
.lw-drawing-board.is-inline:not(.is-input-active) .lw-figure-library{display:none!important}
.lw-graph-formula{display:flex;flex-direction:column;gap:4px}
.lw-graph-formula input,.lw-graph-domain input{width:100%;height:28px;padding:0 8px;border:1px solid var(--draw-border,rgba(255,255,255,.16));border-radius:var(--radius-md);background:color-mix(in srgb,var(--background) 72%,transparent);color:inherit;font:13px/1 ui-monospace,monospace}
.lw-graph-presets{display:flex;flex-wrap:wrap;gap:4px}
.lw-graph-presets>button{height:24px;padding:0 7px;border:1px solid var(--draw-border,rgba(255,255,255,.16));border-radius:var(--radius-pill);background:transparent;color:inherit;font:12px/1 ui-monospace,monospace;cursor:pointer}
.lw-graph-presets>button.is-active{border-color:var(--draw-accent);color:var(--draw-accent)}
.lw-graph-error{margin:0;color:#ff8d8d;font-size:11px;line-height:1.35}
.lw-graph-preview{display:grid;place-items:center;height:108px;border-radius:var(--radius-card);background:color-mix(in srgb,#fff 6%,transparent)}
.lw-graph-preview svg{width:96px;height:96px}
.lw-point-canvas{display:flex;flex-direction:column;gap:8px}
.lw-point-canvas-options{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.lw-point-canvas-density{display:grid;grid-template-columns:auto minmax(70px,1fr) 22px;align-items:center;gap:6px;flex:1;min-width:150px;color:var(--text-muted,#aaa)}
.lw-point-canvas-density input{width:100%;min-width:0}
.lw-point-canvas-density output{text-align:right;font-variant-numeric:tabular-nums}
.lw-point-canvas-board{display:block;width:100%;height:auto;max-height:340px;aspect-ratio:1/1;border:1px solid var(--draw-border,rgba(255,255,255,.16));border-radius:var(--radius-card);background:color-mix(in srgb,var(--background) 80%,transparent);cursor:crosshair;touch-action:none;user-select:none;-webkit-user-select:none;outline:none}
.lw-point-canvas-board:focus-visible{box-shadow:0 0 0 2px color-mix(in srgb,var(--draw-accent,#6af) 60%,transparent)}
.lw-point-canvas-dot{fill:color-mix(in srgb,var(--text,#fff) 38%,transparent);transition:r var(--dur-1) ease,fill var(--dur-1) ease}
.lw-point-canvas-dot.is-used{fill:var(--point-ink,var(--text,#fff))}
.lw-point-canvas-dot.is-hover{r:.16px;fill:var(--draw-accent,#6af)}
.lw-point-canvas-dot.is-start{r:.15px;fill:none;stroke:var(--draw-accent,#6af);stroke-width:.05px}
.lw-point-canvas-current{fill:color-mix(in srgb,var(--draw-accent,#6af) 22%,transparent);stroke:var(--draw-accent,#6af);stroke-width:.05px;pointer-events:none}
.lw-point-canvas-line{fill:none;stroke:var(--point-ink,var(--text,#fff));stroke-width:2.25px;vector-effect:non-scaling-stroke;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
.lw-point-canvas-preview{stroke:var(--draw-accent,#6af);stroke-width:1.5px;vector-effect:non-scaling-stroke;stroke-dasharray:4 4;stroke-linecap:round;pointer-events:none}
.lw-point-canvas-hint{margin:0;min-height:2.7em;color:var(--text-muted,#999);font-size:11px;line-height:1.35}
.lw-point-canvas-actions{display:flex;align-items:center;gap:4px}
.lw-point-canvas-actions .lw-draw-icon:disabled,.lw-point-canvas-lift:disabled{opacity:.4;cursor:default}
.lw-point-canvas-lift{height:32px;padding:0 10px;border:1px solid var(--draw-border,rgba(255,255,255,.16));border-radius:var(--radius-md);background:transparent;color:inherit;font:600 12px/1 var(--ui-font,system-ui);cursor:pointer}
.lw-point-canvas-lift:hover:not(:disabled){background:color-mix(in srgb,var(--text,#fff) 8%,transparent)}
.lw-point-canvas-insert{margin-left:auto;min-height:32px;height:32px;padding:0 14px;font:700 12px/1 var(--ui-font,system-ui)}
.lw-point-canvas-insert:disabled{opacity:.45;cursor:default;box-shadow:none}
@media (pointer:coarse){.lw-point-canvas-actions .lw-draw-icon,.lw-point-canvas-lift,.lw-point-canvas-insert{min-height:44px;height:44px}.lw-point-canvas-actions .lw-draw-icon{width:44px}}
.lw-graph-domain{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.lw-graph-domain label{display:flex;flex-direction:column;gap:3px;font-size:11px}
.lw-laser-layer{position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:70}
.lw-drafting-panel{position:relative;z-index:13;flex:0 0 auto;display:flex;flex-direction:column;gap:8px;margin:10px 14px 0;padding:11px;border:1px solid color-mix(in srgb,var(--draw-accent) 36%,var(--draw-border));border-radius:var(--radius-panel);background:linear-gradient(145deg,color-mix(in srgb,var(--background-secondary) 96%,var(--draw-accent) 4%),color-mix(in srgb,var(--background) 94%,transparent));box-shadow:0 22px 65px rgba(0,0,0,.24),inset 0 1px rgba(255,255,255,.035);color:var(--text,#fff);font-size: 12px;animation:lw-art-studio-in var(--dur-3) cubic-bezier(.2,.8,.2,1)}
.lw-drafting-panel.is-viewport-chrome{position:fixed;z-index:79;top:78px;right:14px;left:auto;width:min(420px,calc(100vw - 28px));max-height:calc(100vh - 170px);margin:0;overflow:auto;background:color-mix(in srgb,var(--background-secondary) 95%,transparent);backdrop-filter:blur(18px);pointer-events:auto}
.lw-drafting-panel-head{display:flex;align-items:center;gap:8px}
.lw-drafting-panel-head>span{width:29px;height:29px;display:grid;place-items:center;border-radius:var(--radius-card);color:var(--on-accent,#111);background:var(--draw-accent)}
.lw-drafting-panel-head>div{display:flex;min-width:0;flex:1;flex-direction:column}
.lw-drafting-panel-head strong{font-size: 12px}
.lw-drafting-panel-head small{color:var(--text-muted,#999);font-size: 12px}
.lw-drafting-group{display:flex;flex-direction:column;gap:6px;padding:8px 9px;border:1px solid var(--draw-border);border-radius:var(--radius-panel);background:color-mix(in srgb,var(--background) 54%,transparent)}
.lw-drafting-group>header{display:flex;align-items:center;gap:7px;min-height:26px}
.lw-drafting-group>header>span{display:grid;place-items:center;width:22px;height:22px;border-radius:var(--radius-md);color:var(--draw-accent);background:color-mix(in srgb,var(--draw-accent) 14%,transparent)}
.lw-drafting-group>header strong{font-size: 12px}
.lw-drafting-group>header small{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-muted,#999);font-size: 12px}
.lw-drafting-group-actions{display:flex;gap:2px}
.lw-drafting-group-actions .lw-draw-icon{width:26px;height:26px;color:var(--text-muted,#999)}
.lw-drafting-group-actions .lw-draw-icon.is-active{color:#fff;background:#c45b2d}
.lw-drafting-rows{display:flex;flex-direction:column;gap:6px}
.lw-drafting-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px}
.lw-construction-layers-open{border:1px solid var(--border-strong);background:var(--panel);color:var(--text);border-radius:var(--radius-sm);height:24px;padding:0 8px;cursor:pointer;font:inherit;font-size:12px}.lw-layer-move{position:relative;display:inline-flex}.lw-layer-move-menu{position:absolute;top:100%;left:0;z-index:5;display:flex;flex-direction:column;min-width:150px;margin-top:4px;padding:4px;background:var(--panel-strong,var(--panel));border:1px solid var(--border-strong);border-radius:var(--radius-md);box-shadow:var(--shadow)}.lw-layer-move-menu button{display:flex;align-items:center;gap:6px;justify-content:flex-start;height:26px;padding:0 8px;white-space:nowrap}.lw-layer-move-menu i{width:10px;height:10px;border-radius:50%;border:1px solid var(--border-strong)}.lw-construction-colour{gap:6px}.lw-construction-colour>span{font-size:12px;color:var(--text-muted)}.lw-construction-swatch{width:20px;height:20px;border-radius:50%;border:1.5px solid var(--border-strong);padding:0;cursor:pointer}.lw-construction-swatch.is-active{outline:2px solid var(--accent);outline-offset:1px}.lw-construction-colour input[type=color]{width:26px;height:22px;padding:0;border:1px solid var(--border-strong);border-radius:var(--radius-sm);background:none;cursor:pointer}
.lw-drafting-segment{display:flex;align-items:center;gap:6px}
.lw-drafting-segment>span,.lw-drafting-field>span{color:var(--text-muted,#9999a7);font-size: 12px;white-space:nowrap}
.lw-drafting-panel .lw-segmented{display:flex;padding:2px;border-radius:var(--radius-card)}
.lw-drafting-panel .lw-segmented button{height:24px;padding:0 8px;font-size: 12px;white-space:nowrap}
.lw-drafting-circle-button{height:28px;padding:0 12px;border:1px solid var(--border-strong,var(--border));border-radius:var(--radius-card);background:var(--panel-strong,transparent);color:var(--text);font:600 12px/1 inherit;cursor:pointer}.lw-drafting-circle-button:hover{border-color:var(--accent)}
.lw-drafting-field{display:flex;align-items:center;gap:5px}
.lw-drafting-field input{width:64px;height:26px;padding:0 6px;border:1px solid var(--draw-border);border-radius:var(--radius-md);background:color-mix(in srgb,var(--background-secondary) 82%,transparent);color:var(--text,#fff);font:inherit;font-size: 12px;font-variant-numeric:tabular-nums}
.lw-drafting-field input:focus{outline:2px solid color-mix(in srgb,var(--draw-accent) 55%,transparent);outline-offset:1px}
.lw-drafting-field small{color:var(--text-muted,#9999a7);font-size: 12px}
.lw-drafting-toggle{display:flex;align-items:center;gap:6px;height:26px;padding:0 8px 0 5px;border:1px solid var(--draw-border);border-radius:var(--radius-md);background:transparent;color:var(--text-muted,#9999a7);font:inherit;font-size: 12px;white-space:nowrap;cursor:pointer}
.lw-drafting-toggle>i{position:relative;width:22px;height:12px;border-radius:var(--radius-md);background:color-mix(in srgb,var(--text,#fff) 18%,transparent);transition:background var(--dur-2) ease}
.lw-drafting-toggle>i::after{content:"";position:absolute;top:1px;left:1px;width:10px;height:10px;border-radius:50%;background:#fff;transition:transform var(--dur-2) ease}
.lw-drafting-toggle.is-active{color:var(--text,#fff);border-color:color-mix(in srgb,var(--draw-accent) 45%,var(--draw-border))}
.lw-drafting-toggle.is-active>i{background:var(--draw-accent)}
.lw-drafting-toggle.is-active>i::after{transform:translateX(10px)}
.lw-drafting-toggle.is-icon{padding:0 7px}.lw-drafting-toggle:disabled{opacity:.45;cursor:not-allowed}.lw-drafting-toggle>svg{flex:0 0 auto}.lw-drafting-toggle.is-active>svg{color:var(--draw-accent)}
.lw-drafting-panel .lw-draw-subtle{height:26px;padding:0 9px;font-size: 12px}
.lw-drafting-direction-icon{display:grid;place-items:center;color:var(--text-muted,#9999a7)}
.lw-drafting-panel-foot{color:var(--text-muted,#8b8b99);font-size: 12px;line-height:1.4}
.lw-drawing-board.is-inline:not(.is-input-active) .lw-drafting-panel{display:none!important}.lw-tablet-canvas-committed{z-index:1;pointer-events:none}.lw-tablet-canvas-live{z-index:2;pointer-events:auto}.lw-canvas-surface.tool-pen,.lw-canvas-surface.tool-art,.lw-canvas-surface.tool-laser,.lw-tablet-canvas.tool-pen,.lw-tablet-canvas.tool-art,.lw-tablet-canvas.tool-laser{cursor:none}.lw-pen-pointer{position:fixed;left:0;top:0;z-index:var(--layer-top);width:24px;height:24px;pointer-events:none;opacity:0;overflow:visible;will-change:transform}.lw-pen-pointer svg{display:block;width:24px;height:24px;overflow:visible}.lw-tablet-canvas.tool-select,.lw-canvas-surface.tool-select{cursor:crosshair}.lw-tablet-canvas.tool-eraser,.lw-canvas-surface.tool-eraser{cursor:cell}.lw-tablet-canvas:focus-visible{box-shadow:inset 0 0 0 2px var(--draw-accent)}.lw-selection-hint{position:absolute;z-index:3;top:18px;left:50%;display:flex;align-items:center;gap:7px;padding:8px 11px;transform:translateX(-50%);border:1px solid rgba(var(--accent-rgb),.32);border-radius:var(--radius-card);color:#28233d;background:rgba(255,255,255,.92);box-shadow:0 8px 24px rgba(0,0,0,.18);font:700 12px/1.2 var(--ui-font,system-ui);pointer-events:none;white-space:nowrap}.lw-selection-rect{--ui:calc(1 / (var(--view-zoom,1) * var(--view-live,1)));position:absolute;z-index:3;min-width:2px;min-height:2px;border:calc(2px * var(--ui)) dashed var(--accent,#2a6f97);background:rgba(var(--accent-rgb),.1);box-shadow:0 0 0 9999px rgba(0,0,0,.08);pointer-events:none}.lw-selection-rect.is-editable{--grip:calc(28px * var(--ui));pointer-events:auto;cursor:move;touch-action:none;user-select:none;border-radius:calc(8px * var(--ui));box-shadow:0 0 0 calc(1px * var(--ui)) rgba(255,255,255,.55),0 calc(6px * var(--ui)) calc(22px * var(--ui)) rgba(var(--accent-rgb),.22);transition:box-shadow var(--dur-2)}.lw-selection-rect.is-editable:active{box-shadow:0 0 0 calc(1px * var(--ui)) rgba(255,255,255,.6),0 calc(12px * var(--ui)) calc(32px * var(--ui)) rgba(var(--accent-rgb),.32)}.lw-page-overlay{position:absolute;inset:0;z-index:4;pointer-events:none}.lw-drawing-board.is-inline .lw-page-overlay{inset:var(--paper-scroll-room,0px);width:calc(100% - 2 * var(--paper-scroll-room,0px));height:calc(100% - 2 * var(--paper-scroll-room,0px))}.lw-selection-scale{position:absolute;z-index:1;width:var(--grip);height:var(--grip);touch-action:none}.lw-selection-scale::before{content:'';position:absolute;inset:28%;border-radius:50%;border:calc(2px * var(--ui)) solid var(--accent,#2a6f97);background:#fff;box-shadow:0 calc(1px * var(--ui)) calc(4px * var(--ui)) rgba(0,0,0,.35)}.lw-selection-scale:hover::before{background:var(--accent,#2a6f97)}
/* Grips sit on the corners and side middles; on a small box they move outwards so all eight stay a grip apart.
   --grip is the hit area (bigger than the dot, for a pen); it keeps its screen size at any view zoom. */
.lw-selection-scale.is-nw,.lw-selection-scale.is-n,.lw-selection-scale.is-ne{top:min(calc(var(--grip) / -2),calc(50% - var(--grip) * 1.5))}.lw-selection-scale.is-sw,.lw-selection-scale.is-s,.lw-selection-scale.is-se{bottom:min(calc(var(--grip) / -2),calc(50% - var(--grip) * 1.5))}.lw-selection-scale.is-nw,.lw-selection-scale.is-w,.lw-selection-scale.is-sw{left:min(calc(var(--grip) / -2),calc(50% - var(--grip) * 1.5))}.lw-selection-scale.is-ne,.lw-selection-scale.is-e,.lw-selection-scale.is-se{right:min(calc(var(--grip) / -2),calc(50% - var(--grip) * 1.5))}.lw-selection-scale.is-n,.lw-selection-scale.is-s{left:calc(50% - var(--grip) / 2)}.lw-selection-scale.is-e,.lw-selection-scale.is-w{top:calc(50% - var(--grip) / 2)}
.lw-selection-scale.is-nw,.lw-selection-scale.is-se{cursor:nwse-resize}.lw-selection-scale.is-ne,.lw-selection-scale.is-sw{cursor:nesw-resize}.lw-selection-scale.is-n,.lw-selection-scale.is-s{cursor:ns-resize}.lw-selection-scale.is-e,.lw-selection-scale.is-w{cursor:ew-resize}
.lw-selection-turn{--hit:max(var(--grip),calc(34px * var(--ui)));--gap:calc(8px * var(--ui));position:absolute;left:50%;top:calc(min(calc(var(--grip) / -2),calc(50% - var(--grip) * 1.5)) - var(--gap));width:0;height:0;z-index:2}
.lw-selection-turn>*{position:absolute;bottom:0}
.lw-selection-turn{translate:var(--turn-shift,0 0)}
.lw-selection-rect[data-rotate-side="bottom"] .lw-selection-turn{top:auto;bottom:calc(min(calc(var(--grip) / -2),calc(50% - var(--grip) * 1.5)) - var(--gap))}
.lw-selection-rect[data-rotate-side="inside"] .lw-selection-turn{top:calc(var(--grip) / 2 + var(--gap))}
.lw-selection-rect[data-rotate-side="bottom"] .lw-selection-turn>*,.lw-selection-rect[data-rotate-side="inside"] .lw-selection-turn>*{bottom:auto;top:0}
.lw-selection-rotate{left:calc(var(--hit) / -2);width:var(--hit);height:var(--hit);display:grid;place-items:center;padding:0;margin:0;border:0;background:transparent;color:var(--accent,#2a6f97);cursor:grab;touch-action:none;-webkit-tap-highlight-color:transparent}
.lw-selection-rotate::before{content:'';position:absolute;left:50%;top:50%;width:calc(24px * var(--ui));height:calc(24px * var(--ui));transform:translate(-50%,-50%);border-radius:50%;border:calc(1.5px * var(--ui)) solid var(--accent,#2a6f97);background:var(--panel-strong,#fff);box-shadow:0 calc(1px * var(--ui)) calc(4px * var(--ui)) rgba(0,0,0,.3);transition:background var(--dur-1)}
.lw-selection-rotate svg{position:relative;width:calc(14px * var(--ui));height:calc(14px * var(--ui));pointer-events:none;stroke-width:2.2}
.lw-selection-rotate:hover,.lw-selection-rotate:focus-visible,.lw-selection-rect[data-turning] .lw-selection-rotate{color:var(--on-accent,#fff);outline:none}
.lw-selection-rotate:hover::before,.lw-selection-rotate:focus-visible::before,.lw-selection-rect[data-turning] .lw-selection-rotate::before{background:var(--accent,#2a6f97)}
.lw-selection-rotate:focus-visible::before{box-shadow:0 0 0 calc(3px * var(--ui)) color-mix(in srgb,var(--accent,#2a6f97) 38%,transparent)}
.lw-selection-rect[data-turning] .lw-selection-rotate{cursor:grabbing}
.lw-selection-rect[data-turning] .lw-selection-scale,.lw-selection-rect[data-turning] .lw-selection-actions,.lw-selection-rect[data-turning]>span{visibility:hidden}
.lw-selection-dial,.lw-selection-axis{position:absolute;display:none;left:0;top:0;width:0;height:0;pointer-events:none;z-index:0}
.lw-selection-rect[data-turning] .lw-selection-dial,.lw-selection-rect[data-turning] .lw-selection-axis{display:block}
.lw-selection-dial::before{content:'';position:absolute;box-sizing:border-box;left:calc(var(--dial-r,60px) * -1);top:calc(var(--dial-r,60px) * -1);width:calc(var(--dial-r,60px) * 2);height:calc(var(--dial-r,60px) * 2);border-radius:50%;border:calc(1px * var(--ui)) dashed color-mix(in srgb,var(--accent,#2a6f97) 50%,transparent)}
.lw-selection-dial b{position:absolute;left:calc(-1px * var(--ui));top:calc(-3px * var(--ui));width:calc(2px * var(--ui));height:calc(6px * var(--ui));border-radius:1px;background:color-mix(in srgb,var(--accent,#2a6f97) 55%,transparent);transform:rotate(var(--a,0deg)) translateY(calc(var(--dial-r,60px) * -1))}
.lw-selection-dial b.is-strong{top:calc(-5px * var(--ui));height:calc(10px * var(--ui));width:calc(2.5px * var(--ui));left:calc(-1.25px * var(--ui));background:var(--accent,#2a6f97)}
.lw-selection-dial b.is-on{top:calc(-8px * var(--ui));height:calc(16px * var(--ui));width:calc(4px * var(--ui));left:calc(-2px * var(--ui));border-radius:2px;background:var(--accent,#2a6f97);box-shadow:0 0 0 calc(2px * var(--ui)) color-mix(in srgb,var(--accent,#2a6f97) 28%,transparent)}
.lw-selection-axis{margin-top:calc(var(--dial-r,60px) * -1);height:var(--dial-r,60px);width:calc(1.5px * var(--ui));margin-left:calc(-.75px * var(--ui));background:linear-gradient(to top,transparent,var(--accent,#2a6f97))}
.lw-selection-angle{position:absolute;left:50%;top:50%;display:none;padding:calc(3px * var(--ui)) calc(9px * var(--ui));border-radius:calc(8px * var(--ui));border:calc(1.5px * var(--ui)) solid var(--accent,#2a6f97);color:var(--text,#222);background:var(--panel-strong,#fff);box-shadow:0 calc(2px * var(--ui)) calc(8px * var(--ui)) rgba(0,0,0,.25);font:700 calc(13px * var(--ui))/1.3 var(--ui-font,system-ui);font-variant-numeric:tabular-nums;white-space:nowrap;pointer-events:none;z-index:3}
.lw-selection-rect[data-turning] .lw-selection-angle{display:block}
.lw-selection-rect[data-detent] .lw-selection-angle{color:var(--on-accent,#fff);background:var(--accent,#2a6f97)}
.lw-selection-rect[data-detent="strong"]{border-style:solid}
.lw-selection-rect[data-sizing] .lw-selection-angle{display:block;top:calc(100% + 18px * var(--ui));transform:translateX(-50%)}
.lw-selection-angle-input{left:calc(var(--hit) / 2 + 6px * var(--ui));width:calc(64px * var(--ui));height:calc(26px * var(--ui));padding:0 calc(6px * var(--ui));border:calc(1.5px * var(--ui)) solid var(--accent,#2a6f97);border-radius:calc(7px * var(--ui));color:var(--text,#222);background:var(--panel-strong,#fff);font:700 calc(13px * var(--ui))/1 var(--ui-font,system-ui);font-variant-numeric:tabular-nums;outline:none;margin-top:calc((var(--hit) - 26px * var(--ui)) / 2)}
.lw-selection-bar-anchor{position:fixed;left:0;top:0;z-index:var(--layer-local-panel);pointer-events:none;visibility:hidden;will-change:transform;--draw-accent:var(--accent,#2a6f97);--draw-border:var(--border-strong,color-mix(in srgb,var(--text,#e9e9ef) 20%,transparent))}
.lw-selection-bar-anchor[data-placed]{visibility:visible}
.lw-selection-bar-anchor[data-hidden]{visibility:hidden}
.lw-selection-bar-anchor .lw-selection-actions{position:static;top:auto;left:auto}
.lw-selection-rect.is-selected{border-style:solid;border-width:calc(1.5px * var(--ui));background:rgba(var(--accent-rgb),.06)}.lw-selection-rect>span{position:absolute;bottom:calc(100% + 5px * var(--ui));left:calc(-2px * var(--ui));padding:calc(3px * var(--ui)) calc(7px * var(--ui));border-radius:calc(6px * var(--ui));color:#fff;background:var(--accent,#2a6f97);font:700 calc(12px * var(--ui))/1.3 var(--ui-font,system-ui);white-space:nowrap}.lw-canvas-meta{display:flex;align-items:center;justify-content:space-between;padding:7px 3px 0;color:var(--text-muted,#9292a0);font-size: 12px}.lw-canvas-meta span{display:flex;align-items:center;gap:6px}.lw-pressure-dot{width:6px;height:6px;border-radius:50%;background:#4bd7a4;box-shadow:0 0 7px #4bd7a4}
.lw-selection-hint.is-correction{border-color:rgba(30,142,115,.42);color:#153b32;background:rgba(242,255,250,.95)}.lw-math-correction-scope{position:absolute;z-index:3;border:1px dashed rgba(60,95,178,.5);border-radius:var(--radius-md);background:rgba(67,102,190,.025);pointer-events:none}.lw-math-step-mark{position:absolute;z-index:4;min-width:5px;min-height:5px;border:2px solid rgba(91,106,151,.5);border-radius:var(--radius-sm);background:rgba(91,106,151,.04);pointer-events:none;transition:border-color var(--dur-3),background var(--dur-3),box-shadow var(--dur-3)}.lw-math-step-mark>span{position:absolute;top:-8px;left:-8px;display:grid;width:17px;height:17px;place-items:center;border-radius:50%;color:#fff;background:#667091;font:800 12px/1 var(--ui-font,system-ui);box-shadow:0 3px 8px rgba(0,0,0,.2)}.lw-math-step-mark.is-start{border-color:var(--accent,#2a6f97);background:rgba(var(--accent-rgb),.06)}.lw-math-step-mark.is-start>span{background:var(--accent,#2a6f97)}.lw-math-step-mark.is-correct{border-color:#249671;background:rgba(36,150,113,.07);box-shadow:0 0 0 3px rgba(36,150,113,.09)}.lw-math-step-mark.is-correct>span{background:#208963}.lw-math-step-mark.is-incorrect,.lw-math-step-mark.is-unreadable{border-color:#dc3f59;background:rgba(220,63,89,.09);box-shadow:0 0 0 3px rgba(220,63,89,.12)}.lw-math-step-mark.is-incorrect>span,.lw-math-step-mark.is-unreadable>span{background:#c9354e}.lw-math-step-mark.is-uncertain{border-color:#d18b25;background:rgba(209,139,37,.09)}.lw-math-step-mark.is-uncertain>span{background:#b87518}.lw-math-error-spot{position:absolute;z-index:7;min-width:12px;min-height:12px;border:3px solid #df304d;border-radius:var(--radius-md);background:rgba(238,45,75,.14);box-shadow:0 0 0 4px rgba(238,45,75,.12),0 0 25px rgba(222,39,69,.3);pointer-events:none;animation:lw-error-pulse 1.35s ease-in-out infinite}.lw-math-error-spot.is-uncertain,.lw-math-error-spot.is-unreadable{border-color:#d38b20;background:rgba(230,151,33,.12);box-shadow:0 0 0 4px rgba(230,151,33,.12)}.lw-math-error-spot>span{position:absolute;bottom:calc(100% + 5px);left:-3px;padding:3px 7px;border-radius:var(--radius-sm);color:#fff;background:#d9304b;font:800 12px/1.2 var(--ui-font,system-ui);white-space:nowrap}.lw-math-error-spot.is-uncertain>span,.lw-math-error-spot.is-unreadable>span{background:#b87518}@keyframes lw-error-pulse{50%{box-shadow:0 0 0 7px rgba(238,45,75,.05),0 0 30px rgba(222,39,69,.34)}}
.lw-math-selection{position:absolute;z-index:4;min-width:5px;min-height:5px;border:2px solid #7259e8;border-radius:var(--radius-sm);background:rgba(114,89,232,.07);box-shadow:0 0 0 3px rgba(114,89,232,.13),0 0 24px rgba(90,67,194,.16);pointer-events:none}.lw-math-selection>span{position:absolute;bottom:calc(100% + 5px);left:-2px;display:flex;align-items:center;gap:4px;padding:3px 7px;border-radius:var(--radius-sm);color:#fff;background:#654dd4;font:700 12px/1.3 var(--ui-font,system-ui);white-space:nowrap}
.lw-conversion-panel{display:flex;min-width:0;min-height:0;flex-direction:column;gap:12px;overflow:auto;padding:14px;border:1px solid color-mix(in srgb,var(--draw-accent) 22%,var(--draw-border));border-radius:var(--radius-panel);background:linear-gradient(155deg,color-mix(in srgb,var(--background-secondary) 94%,var(--draw-accent) 6%),var(--background-secondary));box-shadow:0 20px 55px rgba(0,0,0,.18)}.lw-conversion-head{gap:9px}.lw-conversion-head>div:nth-child(2){display:flex;min-width:0;flex:1;flex-direction:column}.lw-spark{width:30px;height:30px;flex:0 0 auto;border-radius:var(--radius-card)}.lw-mode-switch{display:grid;grid-template-columns:1.25fr .8fr 1fr;padding:3px;border-radius:var(--radius-card);background:color-mix(in srgb,var(--background) 65%,transparent)}.lw-mode-switch button{height:31px;padding:0 6px;font-size: 12px}.lw-auto-detection{display:flex;align-items:center;gap:9px;padding:9px 10px;border:1px dashed color-mix(in srgb,var(--draw-accent) 32%,var(--draw-border));border-radius:var(--radius-card);color:var(--text-muted,#999);background:color-mix(in srgb,var(--draw-accent) 6%,transparent)}.lw-auto-detection.has-result{border-style:solid;color:var(--text,#fff);background:color-mix(in srgb,var(--draw-accent) 11%,transparent)}.lw-auto-detection>svg{flex:0 0 auto;color:var(--draw-accent)}.lw-auto-detection span,.lw-auto-detection strong,.lw-auto-detection small{display:block}.lw-auto-detection strong{font-size: 12px}.lw-auto-detection small{margin-top:2px;color:var(--text-muted,#999);font-size: 12px;line-height:1.35}.lw-confidence-row{gap:8px;font-size: 12px;color:var(--text-muted,#999)}.lw-confidence-row>div{height:5px;flex:1;overflow:hidden;border-radius:var(--radius-card);background:color-mix(in srgb,var(--text,#fff) 8%,transparent)}.lw-confidence-row i{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,#ffb453,#60d7a9);transition:width .3s ease}.lw-confidence-row strong{width:34px;text-align:right;color:var(--text,#fff);font-variant-numeric:tabular-nums}
.lw-token-strip{display:flex;gap:7px;padding:2px 1px 8px;overflow-x:auto}.lw-token{position:relative;display:grid;min-width:47px;place-items:center;padding:7px 5px 5px;border:1px solid var(--draw-border);border-radius:var(--radius-card);background:color-mix(in srgb,var(--background) 62%,transparent)}.lw-token.is-context{border-color:color-mix(in srgb,var(--draw-accent) 58%,var(--draw-border));background:color-mix(in srgb,var(--draw-accent) 10%,var(--background))}.lw-token-value{font:600 19px/1.2 var(--editor-font,serif)}.lw-token-score{font-size: 12px;color:var(--success,#3a8f6d)}.lw-token-score.is-low{color:var(--warning,#9b6414)}.lw-token-context{margin-top:2px;color:var(--accent-readable,var(--draw-accent));font-size: 12px;font-weight:800;letter-spacing:.05em;text-transform:uppercase}.lw-token-alternatives{position:absolute;z-index:3;top:calc(100% + 4px);left:50%;display:none;gap:3px;padding:4px;transform:translateX(-50%);border:1px solid var(--draw-border);border-radius:var(--radius-md);background:var(--background-secondary);box-shadow:0 8px 20px rgba(0,0,0,.28)}.lw-token:hover .lw-token-alternatives,.lw-token:focus-within .lw-token-alternatives{display:flex}.lw-token-alternatives button{width:27px;height:27px;border:0;border-radius:var(--radius-sm);background:transparent;cursor:pointer}.lw-token-alternatives button:hover,.lw-token-alternatives button.is-active{background:color-mix(in srgb,var(--draw-accent) 24%,transparent)}
.lw-correction-field{display:flex;flex-direction:column;gap:6px;color:var(--text-muted,#aaa);font-size: 12px}.lw-correction-field textarea{width:100%;resize:vertical;min-height:53px;padding:9px 10px;border:1px solid var(--draw-border);border-radius:var(--radius-card);outline:none;color:var(--text,#fff);background:color-mix(in srgb,var(--background) 72%,transparent);font:500 13px/1.45 var(--editor-font,ui-monospace,monospace)}.lw-correction-field textarea:focus{border-color:color-mix(in srgb,var(--draw-accent) 65%,transparent);box-shadow:0 0 0 3px color-mix(in srgb,var(--draw-accent) 12%,transparent)}.lw-beautiful-preview{position:relative;display:grid;min-height:100px;place-items:center;overflow:auto;padding:27px 16px 14px;border:1px solid rgba(74,82,110,.12);border-radius:var(--radius-panel);color:#20222c;background:radial-gradient(circle at 20% 10%,rgba(118,84,214,.08),transparent 38%),linear-gradient(145deg,#fff,#f5f6fb);box-shadow:inset 0 1px rgba(255,255,255,.9),0 8px 25px rgba(0,0,0,.12)}.lw-preview-label{position:absolute;top:8px;left:10px;padding:2px 6px;border-radius:var(--radius-sm);color:#737788;background:rgba(100,105,130,.08);font:700 12px/1.4 var(--ui-font,system-ui);letter-spacing:.08em;text-transform:uppercase}.lw-beautiful-preview p{width:100%;margin:0;white-space:pre-wrap;font:500 16px/1.65 var(--editor-font,Georgia,serif)}.lw-math-render{max-width:100%;font-size:18px}.lw-math-render .katex-display{margin:.3em 0}.lw-preview-empty{color:#767988;font-style:italic}.lw-primary-action,.lw-convert-action{display:flex;align-items:center;justify-content:center;gap:8px;min-height:38px;padding:0 14px;border-radius:var(--radius-card);color:var(--on-accent,#11131a);background:var(--draw-accent);box-shadow:0 8px 22px color-mix(in srgb,var(--draw-accent) 24%,transparent)}.lw-primary-action:hover:not(:disabled),.lw-convert-action:hover:not(:disabled){transform:translateY(-1px);filter:brightness(1.07)}
.lw-empty-conversion{display:flex;flex:1;min-height:230px;align-items:center;justify-content:center;flex-direction:column;text-align:center;color:var(--text-muted,#999)}.lw-empty-conversion>svg{margin-bottom:10px;color:var(--accent-readable,var(--draw-accent))}.lw-empty-conversion strong{color:var(--text,#fff)}.lw-empty-conversion p{max-width:290px;margin:7px 0 15px;font-size:12px;line-height:1.6}
.lw-draw-notice{display:flex;align-items:center;gap:7px;margin:0 14px 10px;padding:8px 10px;border:1px solid var(--draw-border);border-radius:var(--radius-card);background:var(--background-secondary);font-size: 12px}.lw-draw-notice.is-success{color:var(--success,#3a8f6d);border-color:color-mix(in srgb,var(--success,#3a8f6d) 28%,transparent)}.lw-draw-notice.is-error{color:var(--danger,#d94b63);border-color:color-mix(in srgb,var(--danger,#d94b63) 28%,transparent)}.lw-draw-notice.is-info{color:var(--accent-readable,var(--draw-accent));border-color:color-mix(in srgb,var(--draw-accent) 32%,transparent)}.lw-draw-notice span{flex:1}.lw-draw-notice button{display:grid;place-items:center;border:0;background:transparent;color:inherit;cursor:pointer}.lw-draw-footer{min-height:55px;flex:0 0 auto;justify-content:space-between;gap:10px;padding:9px 14px;border-top:1px solid var(--draw-border);background:color-mix(in srgb,var(--background-secondary) 92%,transparent)}.lw-footer-actions{gap:8px}.lw-convert-action{min-height:34px}.lw-spin{animation:lw-spin .8s linear infinite}.sr-only{position:absolute!important;width:1px!important;height:1px!important;padding:0!important;margin:-1px!important;overflow:hidden!important;clip:rect(0,0,0,0)!important;white-space:nowrap!important;border:0!important}@keyframes lw-spin{to{transform:rotate(360deg)}}

.lw-drawing-board.is-inline{position:absolute;z-index:4;inset:calc(-1 * var(--paper-scroll-room, 0px));height:auto;min-height:100%;overflow:visible;background:transparent;pointer-events:none} /* extra paper around the write page */
.lw-drawing-board.is-inline:not(.is-input-active),.lw-drawing-board.is-inline:not(.is-input-active) *{pointer-events:none!important}
.lw-drawing-board.is-inline:not(.is-input-active) .lw-conversion-panel,.lw-drawing-board.is-inline:not(.is-input-active) .lw-draw-notice,.lw-drawing-board.is-inline:not(.is-input-active) .lw-art-studio{display:none!important}
.lw-drawing-board.is-inline.is-input-active{pointer-events:auto}
.lw-drawing-board.is-inline.is-input-active .lw-draw-workspace{pointer-events:auto}
.lw-drawing-board.is-inline.is-input-active .lw-canvas-shell{pointer-events:auto}
.lw-drawing-board.is-inline .lw-draw-header{display:none}
.lw-drawing-board.is-inline .lw-draw-footer{display:none}
.lw-drawing-board.is-inline .lw-draw-workspace{position:absolute;inset:0;display:block;min-height:100%;padding:0;pointer-events:none}
.lw-drawing-board.is-inline .lw-canvas-shell{position:absolute;inset:0;display:block;padding:0;border:0;border-radius:0;background:transparent;box-shadow:none;pointer-events:none}
.lw-drawing-board.is-inline .lw-canvas-glow,.lw-drawing-board.is-inline .lw-canvas-meta{display:none}
.lw-drawing-board.is-inline .lw-canvas-surface{position:absolute;inset:0;width:auto;height:auto;min-width:0;min-height:0;aspect-ratio:auto;margin:0;overflow:visible;border-radius:0;background:transparent;box-shadow:none;will-change:auto;pointer-events:none}
.lw-drawing-board.is-inline.is-input-active .lw-canvas-surface{pointer-events:auto}
.lw-drawing-board.is-inline .lw-tablet-canvas{position:absolute;inset:var(--paper-scroll-room, 0px);width:auto;height:auto;pointer-events:none}
.lw-drawing-board.is-inline .lw-tablet-canvas.is-input-active{pointer-events:none}
/* The tool layer shares the ink's box (the page, not the scroll room around it): pose 0–1 × page == pen 0–1 × page. Explicit size: svg is a replaced element. */
.lw-drawing-board.is-inline .lw-drafting-layer{inset:var(--paper-scroll-room, 0px);width:calc(100% - 2 * var(--paper-scroll-room, 0px));height:calc(100% - 2 * var(--paper-scroll-room, 0px))}
.lw-drawing-board.is-inline .lw-conversion-panel,.lw-conversion-panel.is-viewport-chrome{position:fixed;z-index:80;top:78px;right:16px;left:auto;float:none;width:min(370px,calc(100vw - 32px));max-height:calc(100vh - 175px);margin:0;overflow:auto;pointer-events:auto;box-shadow:0 22px 70px rgba(0,0,0,.34)}
.lw-drawing-board.is-inline .lw-draw-notice,.lw-draw-notice.is-viewport-chrome{position:fixed;z-index:81;top:112px;left:50%;width:min(420px,calc(100vw - 28px));margin:0;transform:translateX(-50%);pointer-events:auto;box-shadow:0 13px 34px rgba(0,0,0,.24)}
.lw-drawing-board.is-inline .lw-art-studio,.lw-art-studio.is-viewport-chrome{position:fixed;z-index:79;top:78px;left:14px;right:14px;width:min(900px,calc(100vw - 28px));max-width:calc(100vw - 28px);max-height:calc(100vh - 170px);margin-left:auto;margin-right:auto;transform:none;overflow:auto;background:color-mix(in srgb,var(--background-secondary) 95%,transparent);backdrop-filter:blur(18px);pointer-events:auto}.lw-drawing-board.is-inline:not(.is-input-active) .lw-art-studio{display:none}
@media(max-width:900px){.lw-draw-workspace.has-conversion{grid-template-columns:1fr}.lw-conversion-panel{position:absolute;z-index:5;inset:10px;box-shadow:0 24px 80px rgba(0,0,0,.45)}.lw-draw-range span{display:none}.lw-draw-toolbar{gap:7px}.lw-canvas-surface{width:100%;height:auto}.lw-draw-workspace{padding:10px}}
@media(max-width:900px){.lw-art-studio-body{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.lw-art-control-section{grid-column:1/-1;display:grid;grid-template-columns:1fr 1fr minmax(140px,.7fr)}}
@media(max-width:640px){.lw-draw-header{padding:0 10px}.lw-draw-header-actions .lw-draw-subtle{font-size:0}.lw-draw-toolbar{min-height:54px;padding:7px 9px}.lw-segmented button{font-size:0;padding:0 9px}.lw-draw-range{grid-template-columns:70px 38px}.lw-colors>button:nth-of-type(n+5){display:none}.lw-drawing-board:not(.is-inline) .lw-draw-footer{align-items:stretch;flex-direction:column}.lw-drawing-board:not(.is-inline) .lw-draw-footer>div:first-child{display:none}.lw-footer-actions{display:grid;grid-template-columns:1fr 1fr}.lw-footer-actions button{width:100%}.lw-footer-actions>button:first-child{grid-column:1/-1}}
@media(max-width:640px){.lw-art-studio-body{grid-template-columns:1fr}.lw-art-control-section{grid-column:auto;display:flex}.lw-art-brushes{grid-template-columns:repeat(4,minmax(0,1fr))}.lw-art-special-inks{grid-template-columns:repeat(2,minmax(0,1fr))}.lw-art-quick-width{display:none}.lw-drawing-board.is-inline .lw-art-studio{width:min(900px,calc(100vw - 16px));margin-top:0}}
.lw-tablet-canvas.tool-stamp,.lw-canvas-surface.tool-stamp{cursor:copy}.lw-art-symbol-section{grid-column:1/-1}.lw-art-symbol-heading{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:7px}.lw-art-symbol-heading>.lw-art-section-head{height:auto;min-width:160px;flex:1}.lw-art-symbol-categories{display:flex;align-items:center;gap:3px;padding:3px;border-radius:var(--radius-card);background:color-mix(in srgb,var(--text,#fff) 4%,transparent)}.lw-art-symbol-categories button{height:24px;padding:0 8px;border:1px solid transparent;border-radius:var(--radius-sm);color:var(--text-muted,#999);background:transparent;font:700 12px/1 var(--ui-font,system-ui);cursor:pointer}.lw-art-symbol-categories button:hover{color:var(--text,#fff)}.lw-art-symbol-categories button.is-active{border-color:color-mix(in srgb,var(--draw-accent) 35%,transparent);color:var(--text,#fff);background:color-mix(in srgb,var(--draw-accent) 15%,transparent)}.lw-art-symbols{display:grid;grid-template-columns:repeat(auto-fit,minmax(58px,1fr));gap:4px}.lw-art-symbols>button{height:48px;display:flex;min-width:0;align-items:center;justify-content:center;flex-direction:column;gap:2px;padding:3px;border:1px solid transparent;border-radius:var(--radius-md);color:var(--text-muted,#999);background:transparent;cursor:pointer}.lw-art-symbols>button:hover{color:var(--text,#fff);background:color-mix(in srgb,var(--text,#fff) 6%,transparent);transform:translateY(-1px)}.lw-art-symbols>button.is-active{border-color:color-mix(in srgb,var(--draw-accent) 52%,var(--draw-border));color:var(--accent-readable,var(--draw-accent));background:color-mix(in srgb,var(--draw-accent) 13%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--draw-accent) 10%,transparent)}.lw-art-symbols small{max-width:100%;overflow:hidden;font-size: 12px;text-overflow:ellipsis;white-space:nowrap}.lw-art-current-stroke>span.is-symbol{height:30px;max-height:none;display:grid;flex:1;place-items:center;border-radius:var(--radius-sm);color:var(--art-ink);background:transparent}
@media(max-width:640px){.lw-art-symbol-heading{align-items:stretch;flex-direction:column;gap:5px}.lw-art-symbol-categories{overflow-x:auto}.lw-art-symbol-categories button{flex:1}.lw-art-symbols{grid-template-columns:repeat(4,minmax(0,1fr))}}
.lw-art-studio-tabs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;margin:0 0 9px;padding:4px;border:1px solid var(--draw-border);border-radius:var(--radius-panel);background:color-mix(in srgb,var(--background) 54%,transparent)}.lw-art-studio-tabs>button{min-width:0;height:42px;display:flex;align-items:center;gap:8px;padding:0 10px;border:1px solid transparent;border-radius:var(--radius-card);color:var(--text-muted,#999);background:transparent;cursor:pointer;text-align:left}.lw-art-studio-tabs>button:hover{color:var(--text,#fff);background:color-mix(in srgb,var(--text,#fff) 5%,transparent)}.lw-art-studio-tabs>button.is-active{border-color:color-mix(in srgb,var(--draw-accent) 42%,var(--draw-border));color:var(--text,#fff);background:linear-gradient(135deg,color-mix(in srgb,var(--draw-accent) 17%,transparent),color-mix(in srgb,var(--background-secondary) 78%,transparent));box-shadow:0 5px 16px color-mix(in srgb,var(--draw-accent) 8%,transparent),inset 0 1px rgba(255,255,255,.04)}.lw-art-studio-tabs>button>svg{flex:0 0 auto;color:var(--accent-readable,var(--draw-accent))}.lw-art-studio-tabs>button>span{display:flex;min-width:0;flex-direction:column}.lw-art-studio-tabs strong{font-size: 12px}.lw-art-studio-tabs small{overflow:hidden;color:var(--text-muted,#999);font-size: 12px;text-overflow:ellipsis;white-space:nowrap}.lw-art-studio-body{grid-template-columns:minmax(0,1fr) minmax(190px,220px);align-items:stretch}.lw-art-studio-body>.lw-art-brush-section,.lw-art-studio-body>.lw-art-color-section,.lw-art-studio-body>.lw-art-symbol-section{grid-column:1;grid-row:1}.lw-art-studio-body>.lw-art-control-section{grid-column:2;grid-row:1}.lw-art-studio-body>.lw-art-symbol-section{grid-column:1}.lw-art-symbols{grid-template-columns:repeat(auto-fit,minmax(56px,1fr))}.lw-art-studio-body>section[role="tabpanel"]{animation:lw-art-tab-in var(--dur-2) ease-out}@keyframes lw-art-tab-in{from{opacity:0;transform:translateY(3px)}}
.lw-art-studio-body>.lw-art-control-section{display:flex;flex-direction:column}
@media(max-width:640px){.lw-art-studio-tabs>button{height:38px;justify-content:center;padding:0 6px}.lw-art-studio-tabs>button>span small{display:none}.lw-art-studio-body{grid-template-columns:1fr}.lw-art-studio-body>.lw-art-brush-section,.lw-art-studio-body>.lw-art-color-section,.lw-art-studio-body>.lw-art-symbol-section,.lw-art-studio-body>.lw-art-control-section{grid-column:1;grid-row:auto}.lw-art-symbols{grid-template-columns:repeat(4,minmax(0,1fr))}}
@media(prefers-reduced-motion:reduce){.lw-drawing-board *{scroll-behavior:auto!important;transition:none!important;animation-duration:.001ms!important}}
.lw-selection-loop{position:absolute;inset:0;z-index:4;width:100%;height:100%;overflow:visible;pointer-events:none}
.lw-selection-loop polygon{fill:rgba(42,111,151,.12);stroke:#2a6f97;stroke-width:1.5px;vector-effect:non-scaling-stroke;stroke-dasharray:5 4}
.lw-midpoint-line{position:absolute;inset:0;z-index:4;width:100%;height:100%;overflow:visible;pointer-events:none}.lw-midpoint-line line{stroke:var(--draw-accent);stroke-width:1px;vector-effect:non-scaling-stroke;stroke-dasharray:4 3}.lw-midpoint-dot{position:absolute;z-index:5;width:9px;height:9px;margin:-4.5px 0 0 -4.5px;border:2px solid var(--draw-accent);border-radius:50%;background:var(--background);pointer-events:none}.lw-midpoint-dot.is-middle{width:7px;height:7px;margin:-3.5px 0 0 -3.5px;border:0;background:var(--draw-accent)}
.lw-margin-transcript{position:absolute;top:12px;right:12px;z-index:7;width:min(220px,40%);max-height:46%;overflow:auto;padding:8px 10px;border:1px solid var(--border);border-radius:var(--radius-panel);background:color-mix(in srgb,var(--panel) 92%,transparent);font-size:12px}
.lw-margin-transcript ol{margin:6px 0 0;padding-left:16px}
.lw-margin-transcript button{border:0;background:transparent;color:inherit;cursor:pointer;padding:0}
.lw-margin-transcript input{width:7em}
`

export default DrawingBoard
