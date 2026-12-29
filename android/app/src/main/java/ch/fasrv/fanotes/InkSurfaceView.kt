package ch.fasrv.fanotes

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BlurMaskFilter
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.RectF
import android.graphics.Typeface
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.StaticLayout
import android.text.TextPaint
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.AttributeSet
import android.view.GestureDetector
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.MotionPredictor
import android.view.VelocityTracker
import android.view.ViewConfiguration
import android.view.View
import ch.fasrv.fanotes.ink.A4_WIDTH_MM
import ch.fasrv.fanotes.ink.DraftingDisplay
import ch.fasrv.fanotes.ink.DraftingKind
import ch.fasrv.fanotes.ink.DraftingPose
import ch.fasrv.fanotes.ink.DraftingSample
import ch.fasrv.fanotes.ink.DraftingSnapLock
import ch.fasrv.fanotes.ink.DraftingToolState
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.InkTool
import ch.fasrv.fanotes.ink.PAGE_START_WIDTH
import ch.fasrv.fanotes.ink.SOURCE_A4_PX
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.angleToPoint
import ch.fasrv.fanotes.ink.attachSetSquareToRuler
import ch.fasrv.fanotes.ink.brushOpacity
import ch.fasrv.fanotes.ink.clampCompassRadius
import ch.fasrv.fanotes.ink.compassArcFill
import ch.fasrv.fanotes.ink.compassPencilPoint
import ch.fasrv.fanotes.ink.compassTurnSign
import ch.fasrv.fanotes.ink.defaultCompassPose
import ch.fasrv.fanotes.ink.defaultRulerPose
import ch.fasrv.fanotes.ink.defaultSetSquarePose
import ch.fasrv.fanotes.ink.keepPoseOnSheet
import ch.fasrv.fanotes.ink.lassoHits
import ch.fasrv.fanotes.ink.normToLocalMm
import ch.fasrv.fanotes.ink.pointInsideRuler
import ch.fasrv.fanotes.ink.pointInsideSetSquare
import ch.fasrv.fanotes.ink.radiusMmBetween
import ch.fasrv.fanotes.ink.ribbonOutline
import ch.fasrv.fanotes.ink.rulerLength
import ch.fasrv.fanotes.ink.rulerWidth
import ch.fasrv.fanotes.ink.sampleCompassCircle
import ch.fasrv.fanotes.ink.scaleTicks
import ch.fasrv.fanotes.ink.inkStrokeAllowsShapeSnap
import ch.fasrv.fanotes.ink.FORM_DETECT_NOTICE_TEXT
import ch.fasrv.fanotes.ink.FORM_TAKEN_NOTICE_TEXT
import ch.fasrv.fanotes.ink.InkNotice
import ch.fasrv.fanotes.ink.SCRIBBLE_ERASE_NOTICE_TEXT
import ch.fasrv.fanotes.ink.ShapeSnapWatch
import ch.fasrv.fanotes.ink.detectScribbleEraseOverHandwriting
import ch.fasrv.fanotes.ink.hiddenSectionPictureIds
import ch.fasrv.fanotes.ink.hiddenSectionTextBoxIds
import ch.fasrv.fanotes.ink.shapeRecognizedNotice
import ch.fasrv.fanotes.ink.shapeSnapProfile
import ch.fasrv.fanotes.ink.snapStrokeToShape
import ch.fasrv.fanotes.ink.strokeLooksLikeShape
import ch.fasrv.fanotes.ink.setSquareApexSign
import ch.fasrv.fanotes.ink.setSquareSize
import ch.fasrv.fanotes.ink.shortestAngleDelta
import ch.fasrv.fanotes.ink.snapAngle
import ch.fasrv.fanotes.ink.snapRadiusMm
import ch.fasrv.fanotes.ink.snapToDraftingTools
import ch.fasrv.fanotes.ink.twoFingerTurn
import ch.fasrv.fanotes.input.POST_PEN_IGNORE_MS
import ch.fasrv.fanotes.input.parseTabletButtonMap
import ch.fasrv.fanotes.input.pointerButtonFromAndroid
import ch.fasrv.fanotes.input.rejectsUnmappedMouseButton
import ch.fasrv.fanotes.input.shouldInterceptTabletButton
import ch.fasrv.fanotes.input.tabletButtonAction
import ch.fasrv.fanotes.input.tabletButtonIdentityFromPointer
import ch.fasrv.fanotes.input.PalmState
import ch.fasrv.fanotes.input.PointerAction
import ch.fasrv.fanotes.input.PointerSample
import ch.fasrv.fanotes.input.PointerTool
import ch.fasrv.fanotes.input.fingerMayNavigate
import ch.fasrv.fanotes.input.palmAfterContactEnd
import ch.fasrv.fanotes.input.isPenTool
import ch.fasrv.fanotes.input.shouldRejectFinger
import ch.fasrv.fanotes.input.shouldRejectNonPenInk
import ch.fasrv.fanotes.input.tiltDegrees
import ch.fasrv.fanotes.input.touchPalmState
import ch.fasrv.fanotes.text.PaperKind
import ch.fasrv.fanotes.text.PaperLine
import ch.fasrv.fanotes.text.paperImageFrame
import ch.fasrv.fanotes.text.paperImageCaption
import ch.fasrv.fanotes.text.paperImageSource
import ch.fasrv.fanotes.text.TableAlign
import ch.fasrv.fanotes.text.paperLines
import ch.fasrv.fanotes.text.tableAlignments
import ch.fasrv.fanotes.text.tableRows
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Low-latency paper. Stylus (and an optional mouse) writes; fingers scroll,
 * zoom and turn notes. A resting palm is ignored while the pen is down and
 * for [POST_PEN_IGNORE_MS] after it lifts, the same window the desktop uses.
 *
 * Committed ink is cached in page-pixel tiles. The stroke under the nib is
 * drawn on top of that cache, including predicted motion on Android 14+.
 */
data class PaperCameraSample(
    val zoom: Double,
    val rotation: Double,
    val centreX: Double,
    val centreY: Double,
    val pageWidth: Double,
    val pageHeight: Double,
)

class InkSurfaceView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {
    var session: InkSession? = null
    var inkTool: InkTool = InkTool.PEN
    var style: StrokeStyle = StrokeStyle()
    var fingerDraws: Boolean = false
    /** The page is shown to read: a pen moves it like a finger, and no tool changes anything on it. */
    var readOnly: Boolean = false

    /** The page is the second note beside the main view. */
    var splitPane: Boolean = false
    /** What the host handed over, including pictures folded away in a collapsed section. */
    var backdropSource: List<BackdropSlice> = emptyList()
        private set
    private var shownSource: List<BackdropSlice>? = null
    private var shownSections: Any? = null
    private var shownList: List<BackdropSlice> = emptyList()

    /**
     * The slices on show: a picture a collapsed section holds (`hidden.pictures`, saved by the desktop too) is left
     * out, so it is neither drawn nor hit. Same list object while neither the slices nor the sections change.
     */
    var backdrop: List<BackdropSlice>
        get() {
            val source = backdropSource
            val sections = session?.document?.extras?.get("sections")
            if (shownSource === source && shownSections === sections) return shownList
            shownSource = source
            shownSections = sections
            val folded = if (sections == null || source.none { it.worksheetId.isNotEmpty() }) emptySet() else session?.document?.let(::hiddenSectionPictureIds).orEmpty()
            shownList = if (folded.isEmpty()) source else source.filter { it.worksheetId !in folded }
            return shownList
        }
        set(value) {
            backdropSource = value
            sheetPreview = null
            if (selectedSheetId != null && value.none { it.worksheetId == selectedSheetId && it.placement != null }) selectedSheetId = null
            invalidateTiles()
            // The slices arrive after the first frame (they are decoded off the main thread); without a redraw
            // the worksheet stays invisible until something else, such as a scroll, repaints the view.
            invalidate()
        }
    var onChanged: () -> Unit = {}

    /**
     * A pen stroke was committed or an eraser frame changed ink, and this view already repainted its own tiles. Unlike
     * [onChanged] the host need not refresh the whole canvas for it. Falls back to [onChanged] when nobody sets it.
     */
    var onEdited: (() -> Unit)? = null
    private fun edited() = (onEdited ?: onChanged)()
    /** Tablet-button undo/redo through the note model (sheet-image and PDF-mark history); null falls back to the ink session. */
    var onHistoryRequest: ((redo: Boolean) -> Unit)? = null
    var onStroke: (ch.fasrv.fanotes.ink.InkStroke) -> Unit = {}
    var onErased: (Int) -> Unit = {}
    var onInkNotice: (InkNotice) -> Unit = {}
    var onDismissInkNotice: () -> Unit = {}
    var onWorksheetTool: (Boolean, Boolean) -> Unit = { _, _ -> }
    var onSelection: (Int) -> Unit = {}
    var onPageGrew: (Double, Double, Double, Double, Double, Double) -> Unit = { _, _, _, _, _, _ -> }
    var onPenSample: (Double, Double) -> Unit = { _, _ -> }
    var onSwipeNote: (Int) -> Unit = {}
    var onEdgeHistory: (Int) -> Unit = {}
    var onTogglePaperTask: (Int) -> Unit = {}
    var onFollowMarkdown: (String, Boolean, String?) -> Unit = { _, _, _ -> }
    /** A tap on a drawn study block: its kind and its position among the note's study blocks. */
    var onStudyBlock: (String, Int) -> Unit = { _, _ -> }
    var onCamera: (Float, Float, Float) -> Unit = { _, _, _ -> }
    var onPenActive: (Boolean) -> Unit = {}
    var placingSection = false
    var placingLink = false
    var onLinkChrome: (Boolean, Boolean) -> Unit = { _, _ -> }

    fun publishLinkChrome() = onLinkChrome(placingLink, selectedLinkId != null)
    var linkMarks: List<ch.fasrv.fanotes.desk.NoteLinkMark> = emptyList()
    var worksheetBoxes: List<ch.fasrv.fanotes.desk.AnchoredBox> = emptyList()
        set(value) {
            if (field === value) return
            field = value
            invalidate()
        }
    /** Box currently covered by the on-sheet text field. It stays out of the canvas draw. */
    var activeWorksheetBoxId: String? = null
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }
    private var worksheetBoxFocused = false
    private var worksheetChromeField: RectF? = null
    private var worksheetChromeRemove: RectF? = null
    private val fieldShadow = SoftShadow()
    private val removeShadow = SoftShadow()
    private val boxRingPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    var worksheetHighlights: List<ch.fasrv.fanotes.desk.AnchoredHighlight> = emptyList()
    private var reportedPdfPage = 0
    private var reportedSheet = false
    var onSheetActive: (Boolean) -> Unit = {}
    var onPdfPage: (Int) -> Unit = {}
    var onPdfZoom: (Float, String) -> Unit = { _, _ -> }
    var onPageFocus: () -> Unit = {}
    var pageFrames: List<ch.fasrv.fanotes.desk.PageFrame> = emptyList()
        set(value) {
            // A view resting on the sheet's start keeps resting on it when the PDF column arrives or moves.
            val resting = width > 0 && abs(pageLeft - restLeft()) < 1f && zoom == 1f
            field = value
            reportedPdfPage = 0
            if (resting) {
                pageLeft = restLeft()
                invalidate()
            }
        }

    /**
     * The PDF page column in sheet px (left edge, width), border included; null for other notes. The desktop centres
     * it in the sheet, so the view rests on it and fits its width instead of the sheet's.
     */
    private fun pdfColumn(): Pair<Double, Double>? {
        val first = pageFrames.firstOrNull() ?: return null
        val border = ch.fasrv.fanotes.ink.DESKTOP_PDF_PAGE_BORDER
        return (first.left - border).coerceAtLeast(0.0) to first.width + 2 * border
    }

    /** Sheet px across the view at zoom 1. */
    private fun unitsAcross(): Double = pdfColumn()?.second ?: PAGE_START_WIDTH

    /** Where the sheet's left edge rests: the page start (or the PDF column) at the left padding. */
    private fun restLeft(): Float = padding() - ((pdfColumn()?.first ?: 0.0) * pixelsPerPageUnit()).toFloat()
    /** Study annotations ("Lernen" tools): drawing, hit testing and editing live in [StudyController]. */
    private val studyImages = StudyImageCache { postInvalidate() }
    val study = StudyController(
        object : StudyController.Host {
            override fun studyBox(page: Int) = ch.fasrv.fanotes.study.studyPageBox(
                page, pageFrames, pageLeft.toDouble(), pageTop.toDouble(), pixelsPerPageUnit().toDouble(), sessionWidth(), sessionHeight(),
            )
            override fun studyPages(): List<Pair<Int, ch.fasrv.fanotes.study.PageBox>> =
                (if (pageFrames.isEmpty()) listOf(1) else pageFrames.map { it.page }).mapNotNull { page -> studyBox(page)?.let { page to it } }
            override fun studyDensity() = resources.displayMetrics.density
            override fun studyRedraw() = invalidate()
            override fun studyChrome() = onStudyChrome()
            override fun studyVisiblePage(): Int = studyPages().maxByOrNull { (_, box) ->
                minOf(box.top + box.height, height.toDouble()) - maxOf(box.top, 0.0)
            }?.first ?: 1
        },
        studyImages,
    ) { accentColor }
    var onStudyChrome: () -> Unit = {}
    private var studyLastX = 0.0
    private var studyLastY = 0.0

    var placingHighlight = false
    var placingText = false

    var placingNoteText = false
    var noteTextFields: List<ch.fasrv.fanotes.desk.NoteTextField> = emptyList()
    private var shownFieldsSource: List<ch.fasrv.fanotes.desk.NoteTextField>? = null
    private var shownFieldsSections: Any? = null
    private var shownFieldsPreview: ch.fasrv.fanotes.desk.NoteTextField? = null

    /** The box whose handle is being dragged, at its new place or width; the note gets it once, when the finger or pen lifts. */
    var noteTextFieldPreview: ch.fasrv.fanotes.desk.NoteTextField? = null
    private var shownFieldsList: List<ch.fasrv.fanotes.desk.NoteTextField> = emptyList()

    /**
     * The text boxes on show: a box a collapsed section holds (`hidden.textFields`, as on the desktop) is left out,
     * so it is neither drawn nor hit until the section opens again. Same list object while neither changes.
     */
    private val shownNoteTextFields: List<ch.fasrv.fanotes.desk.NoteTextField>
        get() {
            val source = noteTextFields
            val sections = session?.document?.extras?.get("sections")
            val preview = noteTextFieldPreview
            if (shownFieldsSource === source && shownFieldsSections === sections && shownFieldsPreview === preview) return shownFieldsList
            shownFieldsPreview = preview
            shownFieldsSource = source
            shownFieldsSections = sections
            val folded = if (sections == null || source.isEmpty()) emptySet() else session?.document?.let(::hiddenSectionTextBoxIds).orEmpty()
            val shown = if (folded.isEmpty()) source else source.filter { it.id !in folded }
            shownFieldsList = if (preview == null) shown else shown.map { if (it.id == preview.id) preview else it }
            return shownFieldsList
        }
    var activeNoteTextFieldId: String? = null
    var onPlaceTextField: (ch.fasrv.fanotes.desk.NoteTextField) -> Unit = {}
    var onTextFieldMessage: (String) -> Unit = {}
    var onEditTextField: (String) -> Unit = {}
    /** Where the last tap that opened a box was, in fractions of its text size from its top left corner. */
    internal var noteTextTap: NoteTextTap? = null
    /** A tap on a rendered task box of a text field: box id and the task's 1-based source line. */
    var onToggleNoteTextTask: (String, Int) -> Unit = { _, _ -> }
    /** A tap on a web or mail link inside a rendered text field. */
    var onOpenNoteTextLink: (ch.fasrv.fanotes.desk.FollowedLink) -> Unit = {}
    /** Folds or unfolds the block of a box whose header starts at this place of its text. */
    var onToggleNoteTextFold: (String, Int) -> Unit = { _, _ -> }
    /** Font size new text fields start with: the one last chosen on this device (desktop behaviour). */
    var noteTextFontSize: Int = ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_FONT
    private val textBoxes = NoteTextBoxPainter()

    /** PDF text selection, painted marks and the eraser on marks (PDF notes only). */
    internal val pdfText = PdfSelectionLayer(
        object : PdfSelectionLayer.Host {
            override fun pdfFrames() = pageFrames
            override fun unitToCanvas(x: Double, y: Double): android.graphics.PointF {
                val scale = pixelsPerPageUnit()
                return android.graphics.PointF(pageLeft + (x * scale).toFloat(), pageTop + (y * scale).toFloat())
            }
            override fun unitToCanvasY(y: Double): Float = pageTop + (y * pixelsPerPageUnit()).toFloat()
            override fun screenToUnit(x: Float, y: Float): android.graphics.PointF {
                val (ux, uy) = unrotate(x, y)
                val scale = pixelsPerPageUnit().coerceAtLeast(0.0001f)
                return android.graphics.PointF((ux - pageLeft) / scale, (uy - pageTop) / scale)
            }
            override fun pageTones(page: Int) = backdrop.firstOrNull { it.pdf != null }?.pdf?.tones(page - 1)
            override fun selectionView(): View = this@InkSurfaceView
            override fun density() = resources.displayMetrics.density
            override fun accent() = accentColor
            override fun redraw() = invalidate()
            override fun releaseFingerGesture() {
                fingers.clear()
                peakFingers = 0
                navTap = false
                velocity?.recycle()
                velocity = null
            }
        },
        PdfTextPages { context.cacheDir },
    )

    /** Note text-field placement. This is not the worksheet text-box tool. */
    fun armNoteText(enabled: Boolean) {
        placingNoteText = enabled
        invalidate()
    }

    fun armWorksheetText(enabled: Boolean) {
        placingText = enabled
        if (enabled) placingHighlight = false
        publishWorksheetTool()
    }

    fun armWorksheetHighlight(enabled: Boolean) {
        placingHighlight = enabled
        if (enabled) placingText = false
        publishWorksheetTool()
    }

    private fun publishWorksheetTool() {
        onWorksheetTool(placingText, placingHighlight)
    }
    var onPlaceBox: (String, Int, Double, Double) -> Unit = { _, _, _, _ -> }
    var onPlaceHighlight: (String, ch.fasrv.fanotes.desk.WorksheetHighlight) -> Unit = { _, _ -> }
    /** A finger drag moved or resized a placed picture: worksheet id, placement before, placement after. */
    var onSheetImageMoved: (String, ch.fasrv.fanotes.desk.SheetImagePlacement, ch.fasrv.fanotes.desk.SheetImagePlacement) -> Unit = { _, _, _ -> }
    /** A short two-finger (undo) or three-finger (redo) tap on the page. */
    var onFingerTap: (ch.fasrv.fanotes.input.FingerTapAction) -> Unit = {}
    var onRemoveHighlight: (String) -> Unit = {}
    var onPlaceSection: (Double) -> String = { "" }
    var onSectionChrome: (Boolean) -> Unit = {}
    var sectionGuideY: Float = Float.NaN
    var noteLinkStyle: String = "symbol"
    var selectedLinkId: String? = null
    var onPlaceLink: (Int, Double, Double) -> Unit = { _, _, _ -> }
    var onOpenLink: (String) -> Unit = {}
    var onRemoveLink: (String) -> Unit = {}
    var onToggleSection: (String) -> Unit = { _ -> }
    var onEditBox: (String) -> Unit = { _ -> }
    private val lassoPoints = mutableListOf<StrokePoint>()
    private var lassoing = false
    /** Styled note text, drawn under the ink at the desktop column. */
    var markdown: String = ""
    var editorFontPx: Float = 16f
        set(value) { if (field != value) { field = value; paperBlocks = emptyList(); invalidate() } }
    var editorLineHeight: Float = 1.72f
        set(value) { if (field != value) { field = value; paperBlocks = emptyList(); invalidate() } }
    var contentWidthPx: Float = 820f
        set(value) { if (field != value) { field = value; paperBlocks = emptyList(); invalidate() } }
    var readableLineLength: Boolean = true
        set(value) { if (field != value) { field = value; paperBlocks = emptyList(); invalidate() } }
    var showLineNumbers: Boolean = false
        set(value) {
            if (field == value) return
            field = value
            paperBlocks = emptyList()
            invalidate()
        }
    var workspaceKind: String = "clean"

    fun applyWorkspaceKind(kind: String) {
        val next = ch.fasrv.fanotes.desk.workspaceBackground(kind)
        if (workspaceKind == next) return
        workspaceKind = next
        setBackgroundColor(android.graphics.Color.TRANSPARENT)
        invalidate()
    }

    fun applyDeskChrome(theme: String, systemDark: Boolean) {
        val chrome = ch.fasrv.fanotes.desk.windowChrome(theme, systemDark)
        desk.color = Color.parseColor(chrome.window)
        if (workspaceKind == "clean") setBackgroundColor(desk.color)
        inkPaint.isAntiAlias = ch.fasrv.fanotes.desk.COMMITTED_INK_ANTIALIAS
        tilePaint.isAntiAlias = ch.fasrv.fanotes.desk.COMMITTED_INK_ANTIALIAS
        invalidate()
    }
    var editorFontId: String = "jetbrains"
    var editorTypeface: Typeface = Typeface.MONOSPACE
        private set
    var accentSecondary: Int = Color.parseColor("#6B7280")
        set(value) {
            if (field == value) return
            field = value
            if (isAttachedToWindow) {
                paperBlocks = emptyList()
                invalidate()
            }
        }

    fun setEditorFont(id: String) {
        val next = ch.fasrv.fanotes.desk.editorFontId(id)
        if (editorFontId == next && editorTypeface != Typeface.MONOSPACE) return
        editorFontId = next
        editorTypeface = loadEditorTypeface(context, next)
        paperBlocks = emptyList()
        invalidate()
    }
    var zoomMax: Float = 3.25f
    var zoomSpeed: Int = 5
    /** Desk setting `tablet-buttons`, empty until the factory map is read. */
    var tabletButtons: String = ""
    /** When set, only a real stylus lays ink. Fingers still pan and zoom. */
    var penOnly: Boolean = false
    /** Setting `finger-tap-gestures`: two-finger tap undoes, three-finger tap redoes. */
    var fingerTapGestures: Boolean = true
    /** When set, the next pen tap stamps this desktop art symbol. */
    var placingSymbol: String? = null
    var symbolSize: Double = ch.fasrv.fanotes.ink.ART_SYMBOL_SIZE
    var symbolRotation: Double = 0.0
    var symbolOpacity: Double = 1.0
    var symbolCategory: String = "all"
    var shapeSnapSensitivity: Int = 50
    var scribbleSensitivity: Int = 50
    /** Selection rings, hover, and placed links follow the desktop accent. */
    var accentColor: Int = Color.parseColor("#2A6F97")
    var strokeSmoothing: Float = 0.68f
        set(value) {
            if (field == value) return
            field = value
            if (isAttachedToWindow) {
                invalidateTiles()
                invalidate()
            }
        }
    /** While the on-page editor is open the preview is hidden so the glyphs are not doubled. */
    var showMarkdown: Boolean = true

    private val desk = Paint().apply { color = Color.TRANSPARENT }
    private val paper = Paint().apply { color = Color.parseColor("#FBFCFC") }
    private val ruling = Paint().apply { color = Color.parseColor("#5C6B8E"); alpha = 70 }
    private val inkPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        strokeCap = Paint.Cap.ROUND
    }
    private val hoverPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 2f
        color = Color.parseColor("#2A6F97")
    }
    private val selectPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 3f
        color = Color.parseColor("#2A6F97")
    }
    private val tilePaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    private val tileDest = RectF()
    private val textPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#252630")
        isLinearText = true
        isSubpixelText = true
        typeface = Typeface.create("sans-serif", Typeface.NORMAL)
    }
    private var textLayout: Layout? = null
    private var textStamp = -1f
    private var cachedMarkdown = ""
    private var paperBlocks: List<PaperBlock> = emptyList()
    private var cachedImageEpoch = 0
    private var imageEpoch = 0
    var onPaperImages: () -> Unit = {}
    var paperImages: Map<String, android.graphics.Bitmap> = emptyMap()
        set(value) {
            if (field == value) return
            field = value
            imageEpoch += 1
            paperBlocks = emptyList()
            invalidate()
            onPaperImages()
        }
    private val tableLine = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = Color.parseColor("#D5D0C8")
    }
    private val tableHead = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.parseColor("#F3F0EA")
    }
    private var cacheScale = 0f
    private var nibX = Float.NaN
    private var nibY = Float.NaN
    private var rotation = 0f
    var rulerPose: DraftingPose? = null
    var setSquarePose: DraftingPose? = null
    var compassPose: DraftingPose? = null
    private var guideDrag: GuideDrag? = null
    private var selectedSheetId: String? = null
    private var sheetDrag: SheetDrag? = null
    private var sheetPreview: Pair<String, ch.fasrv.fanotes.desk.SheetImagePlacement>? = null
    private var tapFirstDownAt = 0L
    private var tapMaxFingers = 0
    private var tapTravel = 0f
    private var tapStart = HashMap<Int, Pair<Float, Float>>()
    private val sheetSelectPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#3B82F6")
        style = Paint.Style.STROKE
    }
    private val sheetHandlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#3B82F6") }
    private var snapLock: DraftingSnapLock? = null
    /** The current stroke touched a ruler, set square or compass: it is a construction, never a recognized shape. */
    private var strokeOnGuide = false
    private var shapeSnapped = false
    private var didShapeSnap = false
    private var scribbleHintShown = false
    private val shapeWatch = ShapeSnapWatch()
    private val shapeHandler = Handler(Looper.getMainLooper())
    private val shapeDue = Runnable { onShapeDue() }
    private val guideFill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; color = Color.parseColor("#D7E4F2") }
    private val guideEdge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = Color.parseColor("#1B4F82")
    }
    private val guideTick = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#1B4F82") }
    private var highlighting = false
    private var highlightStartX = 0.0
    private var highlightStartY = 0.0
    private var highlightEndX = 0.0
    private var highlightEndY = 0.0
    private val highlightPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#FFE566") }
    private val captionPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#282A34") }
    private val cardFill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; style = Paint.Style.FILL }
    private val cardEdge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#2E3848")
        style = Paint.Style.STROKE
        alpha = 46
    }
    private var worksheetPlacements: List<ch.fasrv.fanotes.desk.WorksheetPlacement> = emptyList()
    private val guideLabel = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#1B4F82")
        textAlign = Paint.Align.CENTER
    }
    /** Committed-ink tiles by page position; a null value is a tile no stroke reaches, kept without a bitmap. */
    private val tiles = HashMap<Long, Bitmap?>()
    private val tileBounds = ch.fasrv.fanotes.desk.StrokeBoundsCache()
    private val liveLayers = LiveInkLayers()
    private var palm = PalmState()
    private var inkPointer = MotionEvent.INVALID_POINTER_ID

    /** The contact that owns [inkPointer] is a pen: its stroke survives a cancel or a detach, a finger's does not (A-25). */
    private var inkIsPen = false
    private var inkIsFinger = false
    /** A finger that only moves the page otherwise ("Nur Stift") holds the selected ink. */
    private var fingerHoldsSelection = false
    /** The page as the ink was taken in hand. */
    private var heldFrom: List<InkStroke>? = null
    /** Where the pen came down on a text box or link below the selected ink: a drag moves the ink, a tap opens it. */
    private var tapBelowSelection: Pair<Float, Float>? = null
    private var erasing = false
    private var tabletPanId = MotionEvent.INVALID_POINTER_ID
    private var tabletPanX = 0f
    private var tabletPanY = 0f

    // ---- pen quick menu, laser pointer, held eraser button (pointer path) --------------------
    /** Desk setting `pen-quick-hold`: holding the bare tip still opens the quick menu (pens without buttons). */
    var quickMenuLongPress: Boolean = false
    /** Opens the quick menu at view coordinates; `held` when the opening tip is still down and slides. */
    var onQuickMenu: (x: Float, y: Float, held: Boolean) -> Unit = { _, _, _ -> }
    /** The tip that opened the menu moved or lifted (view coordinates). */
    var onQuickMenuDrag: (x: Float, y: Float, lifted: Boolean) -> Unit = { _, _, _ -> }
    /** Laser samples in view coordinates; phase 0 down, 1 move, 2 up. Never ink, never stored. */
    var onLaser: (x: Float, y: Float, t: Long, phase: Int) -> Unit = { _, _, _, _ -> }
    private val quickChord = ch.fasrv.fanotes.ink.QuickMenuGesture()
    private var quickLastX = 0f
    private var quickLastY = 0f
    private val quickMenuDue = Runnable { fireQuickMenuHold() }
    private var lasering = false
    /** Desktop button mask of a held eraser-mapped pen button, fed by hover samples. */
    private var eraserHold = 0
    private var eraserHoverAt = 0L
    private val ERASER_HOLD_FRESH_MS = 400L
    private var buttonMapRaw: String? = null
    private var buttonMap: Map<String, String> = emptyMap()
    private var selecting = false
    private var movingSelection = false
    /** The pen left its spot since it went down in the selection: a trembling tap moves nothing. */
    private var selectionDragged = false
    /** A drag of the selection's rotate handle: the pivot (middle of the selection, sheet units), the starting angle, the angle shown. */
    private var rotatingSelection = false
    private var rotatePivot: Pair<Double, Double>? = null
    private var rotateStartAngle = 0.0
    private var rotateShown = 0.0
    private val rotateHandlePaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val rotateTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textAlign = Paint.Align.CENTER
        isFakeBoldText = true
    }
    private var anchorX = 0.0
    private var anchorY = 0.0
    private var selectRect: FloatArray? = null
    private var predicted: List<StrokePoint> = emptyList()
    private var hoverX = Float.NaN
    private var hoverY = Float.NaN
    private val fingers = LinkedHashMap<Int, Pair<Float, Float>>()
    private var pinchStart = 0f
    private var pinchZoom = 1f
    private var navTap = false
    /** Most fingers down in the current touch gesture; a pinch or two-finger pan lift must not count as a note swipe. */
    private var peakFingers = 0
    private var navTapX = 0f
    private var navTapY = 0f
    private var zoom = 1f
    private var pageLeft = 0f
    private var pageTop = 0f
    private var pendingCamera: PendingCamera? = null

    private data class PendingCamera(val zoom: Float, val rotation: Float, val centreX: Double, val centreY: Double)
    private var velocity: VelocityTracker? = null

    // Momentum after a finger pan. Same camera and tiles as the live pan: only pageLeft/pageTop move, then invalidate().
    private val flinger = android.widget.OverScroller(context)
    private val flingGate = ch.fasrv.fanotes.desk.FlingGate()
    private var flingFracX = 0f
    private var flingFracY = 0f
    private var flingLastLeft = 0f
    private var flingLastTop = 0f
    private var flingZoom = 1f
    private var touchStoppedFling = false
    private val flingStep = Runnable { stepFling() }
    private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onLongPress(event: MotionEvent) {
            // Only one finger that still rests on the sheet: not a tap that is over, not a pinch.
            if (fingers.size != 1) return
            if (!fingerMayNavigate(palm, SystemClock.uptimeMillis())) return
            val (x, y) = screenToNorm(event.x, event.y)
            session?.selectAt(x, y, 0.02)
            // No stroke under the finger on a PDF page: select the PDF text there instead.
            if (session?.selection.isNullOrEmpty() && pageFrames.isNotEmpty() && pdfText.beginLongPress(event)) {
                performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                invalidate()
                return
            }
            performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
            invalidateTiles()
            invalidate()
        }
    })
    private val predictor = if (Build.VERSION.SDK_INT >= 34) MotionPredictor(context) else null

    init {
        isFocusable = true
        isFocusableInTouchMode = true
        setBackgroundColor(Color.TRANSPARENT)
        inkPaint.isAntiAlias = ch.fasrv.fanotes.desk.COMMITTED_INK_ANTIALIAS
        tilePaint.isAntiAlias = ch.fasrv.fanotes.desk.COMMITTED_INK_ANTIALIAS
        if (Build.VERSION.SDK_INT >= 35) {
            requestedFrameRate = 120f
        }
    }

    fun reload() {
        cacheScale = 0f
        textStamp = -1f
        cachedMarkdown = ""
        paperBlocks = emptyList()
        invalidateTiles()
        zoom = 1f
        // Another note: nothing of the last one's view or tool drag may carry over.
        rotation = 0f
        pendingCamera = null
        insetFollowsCamera = false
        selectedSheetId = null
        sheetDrag = null
        guideDrag = null
        pageLeft = restLeft()
        pageTop = topStart()
        invalidate()
        publishCamera()
    }

    fun refresh() {
        invalidateTiles()
        invalidate()
    }

    fun cameraLeft(): Float = pageLeft
    fun cameraTop(): Float = pageTop
    fun cameraScale(): Float = pixelsPerPageUnit()
    fun sheetRotation(): Float = rotation

    /**
     * Screen rect of the inline text field for [id], in the same zoom and scroll as the canvas.
     * [liveText] sizes the card while the field is being typed. Null when the sheet frame is not ready.
     */
    fun worksheetFieldScreenRect(id: String, liveText: String? = null): ch.fasrv.fanotes.desk.WorksheetFieldRect? {
        if (width <= 0 || height <= 0) return null
        val anchored = worksheetBoxes.firstOrNull { it.box.id == id } ?: return null
        val scale = pixelsPerPageUnit()
        val placements = currentPlacements(scale)
        if (placements.isEmpty()) return null
        val place = placements.firstOrNull { it.id == anchored.worksheetId && it.page == anchored.box.page.coerceAtLeast(1) } ?: return null
        worksheetPlacements = placements
        val sheet = ch.fasrv.fanotes.desk.boxOnFrame(anchored.box, place, sessionWidth(), sessionHeight())
        val (sx, sy) = normToScreen(sheet.first, sheet.second)
        val boxWidth = (anchored.box.width * place.width * scale).toFloat().coerceAtLeast(48f * scale)
        val fontSize = (anchored.box.fontSize * scale).toFloat().coerceAtLeast(12f)
        val canvasHeight = ch.fasrv.fanotes.desk.worksheetCardHeightPx(liveText ?: anchored.box.text, boxWidth, fontSize, scale)
        val cover = placements.maxOfOrNull { it.top + it.height + 36.0 } ?: 0.0
        val pageWidth = (sessionWidth() * scale).toFloat()
        val pageHeight = (max(sessionHeight(), cover) * scale).toFloat()
        val density = resources.displayMetrics.density
        return ch.fasrv.fanotes.desk.worksheetFieldFrame(
            anchorX = sx,
            anchorY = sy,
            widthPx = boxWidth,
            canvasHeightPx = canvasHeight,
            pageLeft = pageLeft,
            pageTop = pageTop,
            pageRight = pageLeft + pageWidth,
            pageBottom = pageTop + pageHeight,
            desktopMinPx = ch.fasrv.fanotes.desk.BOX_FIELD_MIN_DP * density,
        )
    }

    /** False for a box a collapsed section holds: it is neither drawn nor edited until the section opens. */
    fun noteTextFieldShown(id: String): Boolean = shownNoteTextFields.any { it.id == id }

    /**
     * Screen rect of a note text field on show, [contentHeightPx] tall (but never lower than an empty box). Null until the
     * sheet has a size, and for a folded box. It is where the box is drawn at rest: a box taller than the rest of its
     * sheet runs over the edge instead of being pushed up or cut, so its editor never hides the line that is typed.
     */
    fun noteTextFieldScreenRect(id: String, contentHeightPx: Float): ch.fasrv.fanotes.desk.WorksheetFieldRect? {
        if (width <= 0 || height <= 0) return null
        val field = shownNoteTextFields.firstOrNull { it.id == id } ?: return null
        val scale = pixelsPerPageUnit()
        val sheetWidth = sessionWidth()
        val sheetHeight = sessionHeight()
        if (sheetWidth <= 0.0 || sheetHeight <= 0.0) return null
        val origin = ch.fasrv.fanotes.desk.noteTextFieldOrigin(field, pageFrames, sheetWidth, sheetHeight)
        val (sx, sy) = normToScreen(origin.first, origin.second)
        val span = ch.fasrv.fanotes.desk.noteTextFieldWidthFraction(field, pageFrames, sheetWidth)
        val density = resources.displayMetrics.density
        val boxWidth = max(96f * density, (span * sheetWidth * scale).toFloat())
        if (!sx.isFinite() || !sy.isFinite() || !boxWidth.isFinite()) return null
        return ch.fasrv.fanotes.desk.WorksheetFieldRect(sx, sy, boxWidth, max(38f * density, contentHeightPx))
    }

    /** Moves the page by px of the screen, as a finger would. */
    fun panBy(dx: Float, dy: Float) {
        if (dx == 0f && dy == 0f) return
        stopFling()
        val (x, y) = unrotate(width / 2f + dx, height / 2f + dy)
        pageLeft += x - width / 2f
        pageTop += y - height / 2f
        clampPan()
        invalidate()
        publishCamera()
    }

    /** Where the text boxes sit on this note: its sheet, or its PDF pages. */
    private fun noteTextSurface(): ch.fasrv.fanotes.desk.NoteTextFieldSurface? {
        val sheetWidth = sessionWidth()
        val sheetHeight = sessionHeight()
        if (sheetWidth <= 0.0 || sheetHeight <= 0.0) return null
        if (pageFrames.isEmpty()) return ch.fasrv.fanotes.desk.NoteTextFieldSurface.sheet(sheetWidth, sheetHeight)
        val pages = pageFrames.map { ch.fasrv.fanotes.ink.PdfInkPage(it.page - 1, it.top, it.width, it.height, it.left) }
        return ch.fasrv.fanotes.desk.NoteTextFieldSurface.pdf(pages, sheetWidth, sheetHeight, 0.0)
    }

    /** The box as stored, on the page it is shown on: a box of a desktop side page is shown on the PDF page itself. */
    private fun draggedField(id: String) = noteTextFields.firstOrNull { it.id == id }?.copy(side = false)

    /** Takes hold of a box at a point of this view, see [dragNoteTextField]. */
    fun grabNoteTextField(id: String, x: Float, y: Float): ch.fasrv.fanotes.desk.NoteTextFieldGrab? {
        val field = draggedField(id) ?: return null
        val (nx, ny) = pageNorm(x, y)
        return noteTextSurface()?.grab(field, nx * sessionWidth(), ny * sessionHeight())
    }

    /** Shows the box held at [grab] under a point of this view; it stays on its sheet, or on the page it is over. */
    fun dragNoteTextField(id: String, grab: ch.fasrv.fanotes.desk.NoteTextFieldGrab, x: Float, y: Float) {
        val field = draggedField(id) ?: return
        val surface = noteTextSurface() ?: return
        val (nx, ny) = pageNorm(x, y)
        val target = surface.moveTarget(grab, nx * sessionWidth(), ny * sessionHeight()) ?: return
        noteTextFieldPreview = field.copy(page = target.page, x = target.x, y = target.y, aspect = surface.sheetAspect)
    }

    /** Shows the box as wide as a drag of its right edge from [fromX], [fromY] to [x], [y] makes it. */
    fun widenNoteTextField(id: String, fromX: Float, fromY: Float, x: Float, y: Float) {
        val stored = noteTextFields.firstOrNull { it.id == id } ?: return
        val field = stored.copy(side = false)
        val surface = noteTextSurface() ?: return
        val pageWidth = surface.box(field)?.pageWidth ?: return
        // From the width on screen: a narrow box is drawn wider than it is stored.
        val shown = 96.0 * resources.displayMetrics.density / (pageWidth * pixelsPerPageUnit()).coerceAtLeast(1.0)
        val moved = (pageNorm(x, y).first - pageNorm(fromX, fromY).first) * sessionWidth()
        noteTextFieldPreview = stored.copy(width = surface.resizedWidth(field, max(field.width, shown), moved).coerceIn(0.12, 0.92))
    }

    private fun noteTextFieldHit(x: Double, y: Double): ch.fasrv.fanotes.desk.NoteTextField? {
        val sheetWidth = sessionWidth()
        val sheetHeight = sessionHeight()
        if (sheetWidth <= 0.0 || sheetHeight <= 0.0) return null
        val scale = pixelsPerPageUnit().coerceAtLeast(0.0001f)
        val (sx, sy) = normToScreen(x, y)
        return shownNoteTextFields.asReversed().firstOrNull { field ->
            val box = noteTextBox(field, scale) ?: return@firstOrNull false
            sx >= box.first.x && sx <= box.first.x + box.second.width && sy >= box.first.y && sy <= box.first.y + box.second.height
        }
    }

    private fun noteTextFontPx(field: ch.fasrv.fanotes.desk.NoteTextField, scale: Float) = (field.fontSize * scale).coerceAtLeast(12f)

    private fun noteTextTop(field: ch.fasrv.fanotes.desk.NoteTextField): Float {
        val origin = ch.fasrv.fanotes.desk.noteTextFieldOrigin(field, pageFrames, sessionWidth(), sessionHeight())
        return normToScreen(origin.first, origin.second).second
    }

    /** Canvas origin and rendered layout of a text field (Markdown drawn as on the desktop). */
    private fun noteTextBox(field: ch.fasrv.fanotes.desk.NoteTextField, scale: Float): Pair<android.graphics.PointF, NoteTextBoxPainter.BoxLayout>? {
        val sheetWidth = sessionWidth()
        val sheetHeight = sessionHeight()
        if (sheetWidth <= 0.0 || sheetHeight <= 0.0) return null
        val origin = ch.fasrv.fanotes.desk.noteTextFieldOrigin(field, pageFrames, sheetWidth, sheetHeight)
        val (sx, sy) = normToScreen(origin.first, origin.second)
        val span = ch.fasrv.fanotes.desk.noteTextFieldWidthFraction(field, pageFrames, sheetWidth)
        val density = resources.displayMetrics.density
        val boxWidth = max(96f * density, (span * sheetWidth * scale).toFloat())
        textBoxes.accent = accentColor
        val layout = textBoxes.layout(field, boxWidth, noteTextFontPx(field, scale), 38f * density, android.graphics.Typeface.DEFAULT, 48f * density)
        return android.graphics.PointF(sx, sy) to layout
    }

    /**
     * A tap (pen or finger) on a text field: ticks a task box, opens a web link, or opens the field for typing.
     * False when no field is there.
     */
    private fun tapNoteTextField(screenX: Float, screenY: Float): Boolean {
        if (shownNoteTextFields.isEmpty()) return false
        val (ux, uy) = unrotate(screenX, screenY)
        val scale = pixelsPerPageUnit().coerceAtLeast(0.0001f)
        for (field in shownNoteTextFields.asReversed()) {
            if (field.id == activeNoteTextFieldId) continue
            val (origin, layout) = noteTextBox(field, scale) ?: continue
            val localX = ux - origin.x
            val localY = uy - origin.y
            val hit = textBoxes.hitAt(layout, localX, localY)
            if (hit != null && field.text.isNotEmpty()) {
                val link = hit.link
                when {
                    hit.taskLine > 0 -> onToggleNoteTextTask(field.id, hit.taskLine)
                    link != null -> onOpenNoteTextLink(link)
                    hit.foldAt >= 0 -> onToggleNoteTextFold(field.id, hit.foldAt)
                }
                return true
            }
            if (localX >= 0 && localX <= layout.width && localY >= 0 && localY <= layout.height) {
                val cell = layout.cellAt(localX, localY)
                val font = noteTextFontPx(field, scale)
                noteTextTap = NoteTextTap(field.id, localX / font, localY / font, cell)
                onEditTextField(field.id)
                return true
            }
        }
        return false
    }

    /** A finger may start a PDF text selection only when the pen is not resting nearby (palm). */
    private fun pdfTextMayTake(event: MotionEvent): Boolean {
        val action = event.actionMasked
        if (action != MotionEvent.ACTION_DOWN) return true
        val tool = toolOf(event, event.actionIndex)
        return tool != PointerTool.FINGER || fingerMayNavigate(palm, SystemClock.uptimeMillis())
    }

    private fun erasePdfMarks(screenX: Float, screenY: Float) {
        if (pageFrames.isEmpty()) return
        val (ux, uy) = unrotate(screenX, screenY)
        pdfText.eraseAt(ux, uy, (eraserRadius() * pixelsPerPageUnit()).toFloat())
    }

    fun revealY(y: Double) {
        val scale = pixelsPerPageUnit()
        pageTop = ch.fasrv.fanotes.desk.revealPageTop(
            y, height, sessionHeight(), scale, topInsetPx, ch.fasrv.fanotes.desk.PAGE_TOP_GAP_DP * resources.displayMetrics.density,
        )
        invalidate()
        publishCamera()
    }

    fun zoomBy(multiplier: Float) {
        zoom = clampZoom(zoom * multiplier)
        settleZoom()
        invalidate()
        publishCamera()
    }

    /** Desktop zoom buttons add or subtract `zoomStepFromSpeed`, they do not multiply. */
    fun zoomByStep(direction: Int) {
        val step = ch.fasrv.fanotes.desk.zoomStepFromSpeed(zoomSpeed)
        zoom = clampZoom((zoom + direction * step).toFloat())
        settleZoom()
        invalidate()
        publishCamera()
    }

    /** Desktop PDF toolbar: Breite, Ganze Seite, and the multiplicative ± steps. */
    fun applyPdfCamera(command: String) {
        val fit = measurePdfFit()
        when (command) {
            "fit-width" -> setCameraZoom(fit.width.toFloat())
            "fit-page" -> setCameraZoom(fit.page.toFloat())
            "in" -> setCameraZoom(ch.fasrv.fanotes.desk.pdfZoomStep(zoom.toDouble(), 1, 0.5, zoomMax.toDouble()).toFloat())
            "out" -> setCameraZoom(ch.fasrv.fanotes.desk.pdfZoomStep(zoom.toDouble(), -1, 0.5, zoomMax.toDouble()).toFloat())
            "rotate" -> {
                rotatePage()
                publishCamera()
            }
        }
    }

    /** Four-finger tap: back to fit (PDF: page width, notes: 100 %) without moving the scroll position. */
    fun resetZoomGesture() {
        if (pageFrames.isNotEmpty()) applyPdfCamera("fit-width") else setCameraZoom(1f)
    }

    fun setCameraZoom(value: Float) {
        zoom = clampZoom(value)
        settleZoom()
        invalidate()
        publishCamera()
    }

    private fun measurePdfFit(): ch.fasrv.fanotes.desk.PdfFitZoom {
        val base = (width - padding() * 2).coerceAtLeast(1f) / unitsAcross().toFloat()
        val column = (pdfColumn()?.second ?: sessionWidth()) * base
        val frameHeight = pageFrames.firstOrNull()?.height ?: sessionHeight()
        val pageHeight = frameHeight * base
        return ch.fasrv.fanotes.desk.pdfFitZoom(
            ch.fasrv.fanotes.desk.PdfFitInput(
                viewWidth = width.toDouble().coerceAtLeast(1.0),
                viewHeight = height.toDouble().coerceAtLeast(1.0),
                columnWidth = column.toDouble(),
                pageHeight = pageHeight,
                min = 0.5,
                max = zoomMax.toDouble(),
            ),
        )
    }

    fun rotatePage() {
        rotation = ch.fasrv.fanotes.desk.rotateViewBy(rotation.toDouble(), 1, 90).toFloat()
        invalidate()
        publishCamera()
    }

    /** Desktop sheet HUD: 15 degrees, either direction. */
    fun rotateBy(direction: Int) {
        rotation = ch.fasrv.fanotes.desk.rotateViewBy(rotation.toDouble(), direction).toFloat()
        invalidate()
        publishCamera()
    }

    fun resetView() {
        zoom = 1f
        rotation = 0f
        pageLeft = restLeft()
        pageTop = topStart()
        settleZoom()
        invalidate()
        publishCamera()
    }

    /** Page point at the page start line (left padding, top row + gap), in source pixels; 0,0 = the page at its start. */
    fun cameraSample(): PaperCameraSample? {
        if (width <= 0 || height <= 0) return null
        val scale = pixelsPerPageUnit().toDouble().coerceAtLeast(0.0001)
        return PaperCameraSample(
            zoom = zoom.toDouble(),
            rotation = rotation.toDouble(),
            centreX = ((padding() - pageLeft) / scale).coerceAtLeast(0.0),
            centreY = ((topStart() - pageTop) / scale).coerceAtLeast(0.0),
            pageWidth = sessionWidth(),
            pageHeight = sessionHeight(),
        )
    }

    fun restoreCamera(zoom: Double, rotation: Double, centreX: Double, centreY: Double, savedPageWidth: Double?, proportional: Boolean) {
        val scaled = ch.fasrv.fanotes.desk.scaledPaperCentre(centreX, centreY, savedPageWidth, sessionWidth(), proportional)
        pendingCamera = PendingCamera(zoom.toFloat(), rotation.toFloat(), scaled.centreX, scaled.centreY)
        if (width > 0 && height > 0) applyPendingCamera()
    }

    private fun applyPendingCamera() {
        val request = pendingCamera ?: return
        if (width <= 0 || height <= 0) return
        pendingCamera = null
        zoom = clampZoom(request.zoom)
        rotation = request.rotation
        val scale = pixelsPerPageUnit()
        pageLeft = padding() - (request.centreX * scale).toFloat()
        pageTop = topStart() - (request.centreY * scale).toFloat()
        insetFollowsCamera = true
        // The saved centre came from a view of another height (rotation, other pane): never open on an empty band.
        clampTop()
        settleZoom()
        invalidate()
        publishCamera()
    }

    fun guideOn(kind: DraftingKind) = when (kind) {
        DraftingKind.RULER -> rulerPose != null
        DraftingKind.SET_SQUARE -> setSquarePose != null
        DraftingKind.COMPASS -> compassPose != null
    }

    fun toggleGuide(kind: DraftingKind) {
        when (kind) {
            DraftingKind.RULER -> rulerPose = if (rulerPose == null) defaultRulerPose() else null
            DraftingKind.SET_SQUARE -> setSquarePose = if (setSquarePose == null) defaultSetSquarePose() else null
            DraftingKind.COMPASS -> compassPose = if (compassPose == null) defaultCompassPose() else null
        }
        invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (oldw == 0) {
            pageLeft = restLeft()
            pageTop = topStart()
        } else if (h != oldh) {
            clampTop()
        }
        clipBounds = android.graphics.Rect(0, 0, w, h)
        invalidateTiles()
        if (w > 0 && h > 0 && pendingCamera != null) applyPendingCamera() else publishCamera()
    }

    override fun onHoverEvent(event: MotionEvent): Boolean {
        trackPenRing(event)
        if (placingSection) {
            sectionGuideY = screenToNorm(event.x, event.y).second.toFloat()
            invalidate()
        }
        val stylusIndex = (0 until event.pointerCount).firstOrNull { index ->
            val tool = event.getToolType(index)
            tool == MotionEvent.TOOL_TYPE_STYLUS || tool == MotionEvent.TOOL_TYPE_ERASER
        }
        if (stylusIndex == null) return super.onHoverEvent(event)
        eraserHold = ch.fasrv.fanotes.input.nextPenEraserHold(
            eraserHold,
            event.getToolType(stylusIndex),
            event.buttonState,
            buttonAssignments(),
            hovering = true,
            // Android sends hover exit right before every touch-down, so only a cancel ends the latch here.
            left = event.actionMasked == MotionEvent.ACTION_CANCEL,
        )
        eraserHoverAt = event.eventTime
        if (event.actionMasked == MotionEvent.ACTION_HOVER_EXIT || event.actionMasked == MotionEvent.ACTION_CANCEL) {
            hoverX = Float.NaN
            hoverY = Float.NaN
            if (!erasing) {
                nibX = Float.NaN
                nibY = Float.NaN
            }
        } else {
            hoverX = event.getX(stylusIndex)
            hoverY = event.getY(stylusIndex)
            nibX = hoverX
            nibY = hoverY
            palm = touchPalmState(palm, sample(event, stylusIndex, PointerAction.HOVER))
        }
        invalidate()
        return true
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        trackPenRing(event)
        if (pageFrames.isNotEmpty() && pdfTextMayTake(event) && pdfText.onTouch(event) { x, y -> unrotate(x, y).let { android.graphics.PointF(it.first, it.second) } }) {
            invalidate()
            return true
        }
        if (placingSection) {
            sectionGuideY = screenToNorm(event.x, event.y).second.toFloat()
            invalidate()
        }
        velocity?.addMovement(event)
        val action = event.actionMasked
        val index = event.actionIndex
        val id = event.getPointerId(index)
        val tool = toolOf(event, index)
        val now = SystemClock.uptimeMillis()
        when (action) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                // Any new contact (finger or pen) stops a running fling at once; that touch is not a tap.
                if (action == MotionEvent.ACTION_DOWN) touchStoppedFling = false
                if (stopFling()) touchStoppedFling = true
                if (action == MotionEvent.ACTION_DOWN) {
                    onPageFocus()
                    tapFirstDownAt = now
                    tapMaxFingers = 0
                    tapTravel = 0f
                    tapStart.clear()
                }
                if (tool == PointerTool.FINGER) {
                    tapMaxFingers = max(tapMaxFingers, event.pointerCount)
                    tapStart[id] = event.getX(index) to event.getY(index)
                } else {
                    tapMaxFingers = 0
                }
                pendingCamera = null
                insetFollowsCamera = false
                val sample = sample(event, index, PointerAction.DOWN)
                palm = touchPalmState(palm, sample)
                if (isPenTool(tool)) penTakesOver(event)
                val asStylus = isPenTool(tool) || (palm.lastStylusAt > 0L && now - palm.lastStylusAt < POST_PEN_IGNORE_MS)
                val identity = tabletButtonIdentityFromPointer(
                    pointerButtonFromAndroid(event.getToolType(index), event.buttonState),
                    asStylus,
                )
                if (isPenTool(tool)) {
                    eraserHold = ch.fasrv.fanotes.input.nextPenEraserHold(eraserHold, event.getToolType(index), event.buttonState, buttonAssignments(), hovering = false)
                }
                // A held eraser button keeps erasing even when this contact lost the button bit.
                val buttonAction = if (isPenTool(tool) && event.eventTime - eraserHoverAt < ERASER_HOLD_FRESH_MS && ch.fasrv.fanotes.input.penEraserHeld(eraserHold, identity)) {
                    "eraser"
                } else {
                    tabletButtonAction(buttonAssignments(), identity)
                }
                if (identity != null && !shouldInterceptTabletButton(buttonAction)) return true
                if (identity != null && buttonAction == "menu" && isPenTool(tool) && inkPointer == MotionEvent.INVALID_POINTER_ID) {
                    openQuickMenu(id, event.getX(index), event.getY(index), held = true)
                    return true
                }
                if (identity != null && buttonAction in setOf("none", "undo", "redo", "pan", "menu")) {
                    when (buttonAction) {
                        "undo" -> onHistoryStep(false)
                        "redo" -> onHistoryStep(true)
                        "pan" -> {
                            tabletPanId = id
                            tabletPanX = event.getX(index)
                            tabletPanY = event.getY(index)
                            if (isPenTool(tool)) {
                                requestUnbufferedDispatch(event)
                                // Pan button + tip that stays put is the desktop quick-menu chord.
                                quickChord.begin(id, ch.fasrv.fanotes.ink.QuickMenuSource.PAN, tabletPanX, tabletPanY, now)
                                scheduleQuickMenu(ch.fasrv.fanotes.ink.QUICK_MENU_HOLD_MS)
                            }
                        }
                    }
                    invalidate()
                    return true
                }
                if (rejectsUnmappedMouseButton(identity, event.getToolType(index), event.buttonState)) return true
                val pointerType = when {
                    isPenTool(tool) -> "pen"
                    tool == PointerTool.FINGER -> "touch"
                    tool == PointerTool.MOUSE -> "mouse"
                    else -> "unknown"
                }
                val rejectInk = identity == null && shouldRejectNonPenInk(pointerType, penOnly)
                if (tool == PointerTool.FINGER && inkPointer != MotionEvent.INVALID_POINTER_ID && fingerHoldsSelection) {
                    // A second finger before the ink moved: the two zoom or scroll the page. After that it changes nothing.
                    if (selectionHeldAndMoved()) return true
                    val first = inkPointer
                    finishInk(true)
                    inkPointer = MotionEvent.INVALID_POINTER_ID
                    val at = event.findPointerIndex(first)
                    if (at >= 0) fingers[first] = event.getX(at) to event.getY(at)
                    peakFingers = fingers.size
                }
                if (!rejectInk && !readOnly && (isPenTool(tool) || tool == PointerTool.MOUSE || (tool == PointerTool.FINGER && fingerDraws))) {
                    if (shouldRejectFinger(tool, palm, now, fingerDraws)) return true
                    if (inkPointer != MotionEvent.INVALID_POINTER_ID) return true
                    inkPointer = id
                    inkIsFinger = tool == PointerTool.FINGER
                    inkIsPen = isPenTool(tool)
                    if (isPenTool(tool)) requestUnbufferedDispatch(event)
                    beginInk(event, index, tool, identity, buttonAction)
                    if (quickMenuLongPress && isPenTool(tool) && inkPointer == id && session?.livePoints?.isNotEmpty() == true && !erasing) {
                        quickChord.begin(id, ch.fasrv.fanotes.ink.QuickMenuSource.INK, event.getX(index), event.getY(index), now)
                        scheduleQuickMenu(ch.fasrv.fanotes.ink.QUICK_MENU_LONG_PRESS_MS)
                    }
                } else if (guideDrag != null || sheetDrag != null) {
                    // A tool already owns this gesture. A second finger does not pan it away,
                    // but on the ruler it joins in and turns it.
                    if (tool == PointerTool.FINGER && fingerMayNavigate(palm, now)) joinGuideTurn(id, event, index)
                } else if (fingerMayNavigate(palm, now)) {
                    if (fingers.isEmpty() && (tryBeginGuideDrag(id, event, index) || tryBeginSheetDrag(id, event, index))) {
                        navTap = false
                    } else if (fingers.isEmpty() && tool == PointerTool.FINGER && tryHoldSelection(id, event, index)) {
                        navTap = false
                        return true
                    } else {
                        if (fingers.isEmpty()) {
                            peakFingers = 0
                            navTapX = event.getX(index)
                            navTapY = event.getY(index)
                            navTap = true
                        } else {
                            navTap = false
                        }
                        fingers[id] = event.getX(index) to event.getY(index)
                        peakFingers = maxOf(peakFingers, fingers.size)
                    }
                    if (fingers.size == 1) {
                        velocity?.recycle()
                        velocity = VelocityTracker.obtain()
                        velocity?.addMovement(event)
                        gestures.onTouchEvent(event)
                    } else {
                        pinchStart = fingerSpan()
                        pinchZoom = zoom
                    }
                }
            }
            MotionEvent.ACTION_MOVE -> {
                if (tapStart.isNotEmpty()) {
                    for (i in 0 until event.pointerCount) {
                        val origin = tapStart[event.getPointerId(i)] ?: continue
                        tapTravel = max(tapTravel, hypot(event.getX(i) - origin.first, event.getY(i) - origin.second))
                    }
                }
                if (quickChord.menuPointer != MotionEvent.INVALID_POINTER_ID) {
                    val menuIndex = event.findPointerIndex(quickChord.menuPointer)
                    if (menuIndex >= 0) {
                        onQuickMenuDrag(event.getX(menuIndex), event.getY(menuIndex), false)
                        return true
                    }
                }
                if (tabletPanId != MotionEvent.INVALID_POINTER_ID) {
                    val panIndex = event.findPointerIndex(tabletPanId)
                    if (panIndex >= 0) {
                        val x = event.getX(panIndex)
                        val y = event.getY(panIndex)
                        quickLastX = x
                        quickLastY = y
                        // Inside the slop the sheet waits: the contact may still be the quick menu.
                        if (quickChord.isCandidate(tabletPanId) && quickChord.move(tabletPanId, x, y, quickSlopPx())) return true
                        if (!quickChord.pending) removeCallbacks(quickMenuDue)
                        pageLeft += x - tabletPanX
                        pageTop += y - tabletPanY
                        clampPan()
                        tabletPanX = x
                        tabletPanY = y
                        invalidate()
                        publishCamera()
                    }
                    return true
                }
                if (inkPointer != MotionEvent.INVALID_POINTER_ID) {
                    val inkIndex = event.findPointerIndex(inkPointer)
                    if (inkIndex >= 0) {
                        if (quickChord.isCandidate(inkPointer)) {
                            quickLastX = event.getX(inkIndex)
                            quickLastY = event.getY(inkIndex)
                            if (!quickChord.move(inkPointer, quickLastX, quickLastY, quickSlopPx())) removeCallbacks(quickMenuDue)
                        }
                        moveInk(event, inkIndex)
                    }
                } else if (guideDrag != null) {
                    moveGuide(event)
                } else if (sheetDrag != null) {
                    moveSheetDrag(event)
                } else if (fingerMayNavigate(palm, now)) {
                    if (navTap) {
                        val at = event.findPointerIndex(fingers.keys.firstOrNull() ?: -1).coerceAtLeast(0)
                        val dx = event.getX(at) - navTapX
                        val dy = event.getY(at) - navTapY
                        if (dx * dx + dy * dy > 24f * 24f) navTap = false
                    }
                    moveFingers(event)
                    if (fingers.size == 1) gestures.onTouchEvent(event)
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP, MotionEvent.ACTION_CANCEL -> {
                val cancelled = action == MotionEvent.ACTION_CANCEL
                // A pointer the system rejected after delivering it (palm rejection, API 33+) comes up flagged
                // instead of cancelled. It must not commit a stamp, a link tap or a stroke either.
                val revoked = cancelled || (Build.VERSION.SDK_INT >= 33 && (event.flags and MotionEvent.FLAG_CANCELED) != 0)
                // The pen is released whether or not it started ink: mapped tablet buttons, tap tools and a
                // second pointer all return before an ink pointer exists, and a stuck lock blocks finger pan and zoom.
                palm = palmAfterContactEnd(
                    palm,
                    tool,
                    cancelled,
                    if (cancelled) List(event.pointerCount) { toolOf(event, it) } else emptyList(),
                    event.eventTime,
                )
                if (quickChord.isMenuPointer(id) || (cancelled && quickChord.menuPointer != MotionEvent.INVALID_POINTER_ID)) {
                    // A cancelled slide picks nothing; the menu stays open for a tap.
                    if (revoked) onQuickMenuDrag(Float.NaN, Float.NaN, true) else onQuickMenuDrag(event.getX(index), event.getY(index), true)
                    quickChord.end()
                } else if (id == tabletPanId && !revoked && quickChord.tapUp(id, now)) {
                    // A quick pan-button tap without moving: the menu stays open for a tap choice.
                    openQuickMenu(id, event.getX(index), event.getY(index), held = false)
                    quickChord.end()
                }
                if (quickChord.pointerId == id || cancelled) {
                    removeCallbacks(quickMenuDue)
                    quickChord.end(if (cancelled) MotionEvent.INVALID_POINTER_ID else id)
                }
                if (cancelled) eraserHold = 0
                if (id == tabletPanId || cancelled) tabletPanId = MotionEvent.INVALID_POINTER_ID
                if (cancelled) guideDrag = null else liftGuideFinger(id, event)
                if (sheetDrag?.pointerId == id || cancelled) finishSheetDrag(event, revoked)
                if (!revoked && fingerTapGestures && tapMaxFingers >= 2 && fingers.size == 1 && fingers.containsKey(id)) {
                    // The last finger of a multi-finger contact lifts now.
                    val slop = ViewConfiguration.get(context).scaledTouchSlop.toFloat()
                    val verdict = ch.fasrv.fanotes.input.classifyFingerTap(tapMaxFingers, now - tapFirstDownAt, tapTravel, slop)
                    tapMaxFingers = 0
                    if (verdict != ch.fasrv.fanotes.input.FingerTapAction.NONE) onFingerTap(verdict)
                }
                if (cancelled) tapMaxFingers = 0
                val endingInk = id == inkPointer || cancelled
                if (endingInk && inkPointer != MotionEvent.INVALID_POINTER_ID) {
                    val inkIndex = event.findPointerIndex(inkPointer).coerceAtLeast(0)
                    if (!revoked && inkIndex < event.pointerCount) {
                        moveInk(event, inkIndex)
                    }
                    // A pen stroke the system took over (notification shade, a call, an app switch) keeps what was drawn, up to
                    // its last real sample. Android marks that with FLAG_CANCELED too, so the flag is no sign of a palm: the pen
                    // is none. Only a finger's stroke is dropped (A-25).
                    val fingerTapped = fingerHoldsSelection && !selectionHeldAndMoved() && !revoked && !touchStoppedFling
                    val onHandle = rotatingSelection
                    finishInk(revoked && !inkIsPen)
                    inkPointer = MotionEvent.INVALID_POINTER_ID
                    // The finger moved nothing: its tap means what lies there, as without a selection.
                    if (fingerTapped && !onHandle) fingerTapOnPage(event.getX(index), event.getY(index))
                }
                val taskTap = navTap && fingers.size == 1 && fingers.containsKey(id) && !revoked && !touchStoppedFling
                val panFling = if (action == MotionEvent.ACTION_UP && fingers.size == 1 && fingers.containsKey(id) && ch.fasrv.fanotes.desk.mayStartFling(
                        isFinger = tool == PointerTool.FINGER,
                        cancelled = revoked,
                        peakFingers = peakFingers,
                        toolOwnsContact = endingInk || guideDrag != null || sheetDrag != null || tabletPanId != MotionEvent.INVALID_POINTER_ID,
                    )
                ) fingerFlingVelocity() else null
                var swiped = false
                val detectorTold = cancelled || fingers.containsKey(id)
                // A system cancel ends every pointer at once; removing only this one would leave stale fingers behind.
                if (cancelled) {
                    fingers.clear()
                    navTap = false
                }
                if (fingers.remove(id) != null && fingers.size < 2 && !revoked) {
                    if (taskTap && fingerTapOnPage(event.getX(index), event.getY(index))) navTap = false
                    else if (taskTap && event.eventTime - event.downTime < ViewConfiguration.getLongPressTimeout() && tryLassoTap(event.getX(index), event.getY(index))) navTap = false
                    else swiped = maybeSwipe(event)
                    settleZoom()
                    if (panFling != null && !swiped) startFling(panFling.first, panFling.second)
                }
                if (fingers.isEmpty()) {
                    velocity?.recycle()
                    velocity = null
                }
                // The last finger's UP and a CANCEL must reach the detector too, or its long-press timer outlives the touch.
                if (detectorTold && fingers.size <= 1) gestures.onTouchEvent(event)
            }
        }
        return true
    }

    /** What a finger's tap on the page means: a text box, a task, a link, a study block or a picture. */
    private fun fingerTapOnPage(x: Float, y: Float): Boolean =
        tapNoteTextField(x, y) || tryTogglePaperTask(x, y) || tryFollowPaperLink(x, y) || tryOpenStudyBlock(x, y) || trySelectSheetImage(x, y)

    /** The lasso with a finger that does not draw: its tap picks one stroke like the pen's, on empty paper it clears. */
    private fun tryLassoTap(screenX: Float, screenY: Float): Boolean {
        val current = session ?: return false
        if (inkTool != InkTool.LASSO || readOnly || study.active) return false
        val (x, y) = screenToNorm(screenX, screenY)
        val hit = tappedStroke(current, x, y, finger = true)
        if (hit == null && current.selection.isEmpty()) return false
        current.selectIndices(setOfNotNull(hit))
        if (hit != null) onInkNotice(InkNotice("info", ch.fasrv.fanotes.ink.SELECT_DRAG_NOTICE))
        onSelection(current.selection.size)
        invalidateTiles()
        invalidate()
        return true
    }

    private fun tappedStroke(current: InkSession, x: Double, y: Double, finger: Boolean): Int? = strokeAtTap(
        current.document.strokes, x, y, sessionWidth().toDouble(), sessionHeight().toDouble(), pixelsPerPageUnit().toDouble(),
        (if (finger) FINGER_TAP_BESIDE_DP else PEN_TAP_BESIDE_DP) * resources.displayMetrics.density.toDouble(),
    )

    /** The lasso came down and lifted at one place: a tap on a stroke, not a loop. */
    private fun lassoWasTap(): Boolean {
        val first = lassoPoints.firstOrNull() ?: return false
        val scale = pixelsPerPageUnit().toDouble()
        val travel = (if (inkIsFinger) FINGER_TAP_TRAVEL_DP else SELECTION_DRAG_SLOP_DP) * resources.displayMetrics.density
        return lassoPoints.all { hypot((it.x - first.x) * sessionWidth() * scale, (it.y - first.y) * sessionHeight() * scale) <= travel }
    }

    /** Whether the ink held by the pointer has left its place. */
    private fun selectionHeldAndMoved() = if (rotatingSelection) rotateShown != 0.0 else selectionDragged

    /** A finger that does not draw still moves and turns the ink the lasso selected. */
    private fun tryHoldSelection(id: Int, event: MotionEvent, index: Int): Boolean {
        val current = session ?: return false
        if (inkTool != InkTool.LASSO || readOnly || study.active || current.selection.isEmpty()) return false
        if (inkPointer != MotionEvent.INVALID_POINTER_ID) return false
        val (x, y) = screenToNorm(event.getX(index), event.getY(index))
        if (!rotateHandleHit(event.getX(index), event.getY(index)) && !insideSelection(x, y, finger = true)) return false
        inkPointer = id
        inkIsFinger = true
        inkIsPen = false
        fingerHoldsSelection = true
        if (rotateHandleHit(event.getX(index), event.getY(index))) beginSelectionTurn(current, x, y) else beginSelectionDrag(current, x, y)
        invalidate()
        return true
    }

    /**
     * Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z of a hardware keyboard. True when [event] is one of them; while a stroke is under
     * way it is taken but does nothing, so the ink never changes below the pen.
     */
    fun historyKey(event: android.view.KeyEvent, step: (redo: Boolean) -> Unit = ::onHistoryStep): Boolean {
        val key = when (event.keyCode) {
            android.view.KeyEvent.KEYCODE_Z -> "z"
            android.view.KeyEvent.KEYCODE_Y -> "y"
            else -> return false
        }
        val command = ch.fasrv.fanotes.desk.editorHistoryCommand(event.isCtrlPressed, event.isShiftPressed, event.isAltPressed, event.isMetaPressed, key) ?: return false
        if (inkPointer == MotionEvent.INVALID_POINTER_ID && !readOnly) step(command == "redo")
        return true
    }

    override fun onKeyDown(keyCode: Int, event: android.view.KeyEvent): Boolean = historyKey(event) || super.onKeyDown(keyCode, event)

    private fun onHistoryStep(redo: Boolean) {
        val route = onHistoryRequest
        if (route != null) {
            route(redo)
            return
        }
        val done = if (redo) session?.redo() else session?.undo()
        if (done == true) {
            invalidateTiles()
            onChanged()
        }
    }

    private fun buttonAssignments(): Map<String, String> {
        if (buttonMapRaw != tabletButtons) {
            buttonMapRaw = tabletButtons
            buttonMap = parseTabletButtonMap(tabletButtons)
        }
        return buttonMap
    }

    private fun quickSlopPx() = ch.fasrv.fanotes.ink.QUICK_MENU_SLOP_DP * resources.displayMetrics.density

    private fun scheduleQuickMenu(delayMs: Long) {
        removeCallbacks(quickMenuDue)
        postDelayed(quickMenuDue, delayMs)
    }

    private fun openQuickMenu(pointer: Int, x: Float, y: Float, held: Boolean) {
        removeCallbacks(quickMenuDue)
        if (held) quickChord.open(pointer) else quickChord.end()
        onQuickMenu(x, y, held)
    }

    /** The hold timer: the candidate stayed still long enough. A started stroke is dropped, not committed. */
    private fun fireQuickMenuHold() {
        val pointer = quickChord.pointerId
        if (!quickChord.holdDue(pointer, SystemClock.uptimeMillis())) return
        // Still inside the slop, so the start is where the pen is.
        val x = quickChord.startX
        val y = quickChord.startY
        if (quickChord.source == ch.fasrv.fanotes.ink.QuickMenuSource.INK) {
            if (inkPointer != pointer) return
            finishInk(cancel = true)
            inkPointer = MotionEvent.INVALID_POINTER_ID
        } else {
            tabletPanId = MotionEvent.INVALID_POINTER_ID
        }
        openQuickMenu(pointer, x, y, held = true)
        invalidate()
    }

    /**
     * Fill tool (docs/INK_FILL_MARKER_SPEC.md): while on, a tap on the page fills the closed area under it with the
     * current pen or marker instead of drawing.
     */
    var fillMode = false
        set(value) {
            field = value
            if (value) midpointMode = false
        }

    /** Midpoint tool: two taps mark the middle between them with a small cross. */
    var midpointMode = false
        set(value) {
            field = value
            if (value) fillMode = false
            if (!value && midpointA != null) {
                midpointA = null
                invalidate()
            }
        }
    /** First point of the midpoint pair in page px, or null. */
    private var midpointA: DoubleArray? = null
    private var fillBusy = false
    private val fillExecutor: java.util.concurrent.ExecutorService by lazy {
        java.util.concurrent.Executors.newSingleThreadExecutor { job ->
            Thread({
                android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND)
                job.run()
            }, "fanotes-ink-fill").apply { isDaemon = true }
        }
    }

    /** The cell raster of ink the fill floods: non-fill strokes of the window painted into an alpha bitmap, alpha > 64 is wall. */
    private fun fillBarrier(
        strokes: List<InkStroke>,
        window: ch.fasrv.fanotes.ink.FillWindow,
        sheetWidth: Double,
        sheetHeight: Double,
        smoothing: Double,
    ): ByteArray? {
        val bitmap = try {
            Bitmap.createBitmap(window.cols, window.rows, Bitmap.Config.ALPHA_8)
        } catch (_: OutOfMemoryError) {
            return null
        }
        try {
            val canvas = Canvas(bitmap)
            val raster = (1.0 / window.cell).toFloat()
            canvas.translate((-window.originX * raster).toFloat(), (-window.originY * raster).toFloat())
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.FILL
                strokeCap = Paint.Cap.ROUND
            }
            val right = window.originX + window.cols * window.cell
            val bottom = window.originY + window.rows * window.cell
            for (stroke in strokes) {
                if (stroke.pointCount == 0 || stroke.brush == ch.fasrv.fanotes.ink.FILL_BRUSH) continue
                val box = stroke.bounds()
                if (!box[0].isNaN()) {
                    val pad = stroke.baseWidth * 3.0 + 4.0
                    if (box[2] * sheetWidth < window.originX - pad || box[0] * sheetWidth > right + pad ||
                        box[3] * sheetHeight < window.originY - pad || box[1] * sheetHeight > bottom + pad
                    ) continue
                }
                paintCommittedStroke(canvas, paint, stroke, raster, sheetWidth, sheetHeight, smoothing, Color.BLACK)
            }
            val rowBytes = bitmap.rowBytes
            val buffer = java.nio.ByteBuffer.allocate(bitmap.byteCount)
            bitmap.copyPixelsToBuffer(buffer)
            val alpha = buffer.array()
            val barrier = ByteArray(window.cols * window.rows)
            for (y in 0 until window.rows) {
                var from = y * rowBytes
                var to = y * window.cols
                for (x in 0 until window.cols) {
                    if ((alpha[from].toInt() and 0xFF) > 64) barrier[to] = 1
                    from += 1
                    to += 1
                }
            }
            return barrier
        } finally {
            bitmap.recycle()
        }
    }

    /** A tap in fill mode: raster the visible ink off the main thread, flood from the tap, insert the fill under the ink. */
    private fun fillTap(screenX: Float, screenY: Float) {
        val current = session ?: return
        if (fillBusy) return
        val scale = pixelsPerPageUnit().coerceAtLeast(0.0001f)
        val sheetWidth = sessionWidth()
        val sheetHeight = sessionHeight()
        val (ux, uy) = unrotate(screenX, screenY)
        val tapX = (ux - pageLeft) / scale.toDouble()
        val tapY = (uy - pageTop) / scale.toDouble()
        var minX = Double.POSITIVE_INFINITY
        var minY = Double.POSITIVE_INFINITY
        var maxX = Double.NEGATIVE_INFINITY
        var maxY = Double.NEGATIVE_INFINITY
        for ((cx, cy) in listOf(0f to 0f, width.toFloat() to 0f, 0f to height.toFloat(), width.toFloat() to height.toFloat())) {
            val (px, py) = unrotate(cx, cy)
            val x = (px - pageLeft) / scale.toDouble()
            val y = (py - pageTop) / scale.toDouble()
            minX = min(minX, x); maxX = max(maxX, x)
            minY = min(minY, y); maxY = max(maxY, y)
        }
        // One cell is one dp at the current zoom, so the fill sees what the eye sees.
        val density = resources.displayMetrics.density.toDouble()
        val window = ch.fasrv.fanotes.ink.fillWindow(minX, minY, maxX, maxY, sheetWidth, sheetHeight, density / scale.toDouble())
        if (window == null) {
            onInkNotice(InkNotice("info", ch.fasrv.fanotes.ink.FILL_TAP_NOTICE_TEXT))
            return
        }
        val strokes = current.document.strokes
        val smoothing = strokeSmoothing.toDouble()
        val drawing = style.purpose == "art"
        // Pen: solid and opaque. Marker (drawing mode): the chosen colour, ink effect and opacity.
        val fillStyle = if (drawing) {
            style.copy(opacity = style.opacity ?: 1.0, purpose = "art")
        } else {
            style.copy(colorEffect = "solid", opacity = 1.0, purpose = "art")
        }
        fillBusy = true
        fillExecutor.execute {
            val result: ch.fasrv.fanotes.ink.FillResult? = try {
                val barrier = fillBarrier(strokes, window, sheetWidth, sheetHeight, smoothing)
                barrier?.let {
                    ch.fasrv.fanotes.ink.InkFill.findEnclosedFill(
                        it, window.cols, window.rows, window.cellX(tapX), window.cellY(tapY),
                        ch.fasrv.fanotes.ink.FillOptions(gapRadius = 3.0, tuckRadius = 1.5),
                    )
                }
            } catch (_: Throwable) {
                null
            }
            post {
                fillBusy = false
                // Any edit in the meantime moved the page on; the tap no longer means what it did.
                if (session !== current || current.document.strokes !== strokes) return@post
                when (result) {
                    is ch.fasrv.fanotes.ink.FillResult.Filled -> {
                        val points = result.points.map {
                            StrokePoint(window.pageX(it.x) / sheetWidth, window.pageY(it.y) / sheetHeight, 0.0, 0.5, 0.0, 0.0, "pen")
                        }
                        val fill = current.commitFill(points, fillStyle, nowIso())
                        if (fill != null) {
                            invalidateTiles(fill)
                            onChanged()
                            invalidate()
                        }
                    }
                    is ch.fasrv.fanotes.ink.FillResult.Open -> onInkNotice(InkNotice("info", ch.fasrv.fanotes.ink.FILL_OPEN_NOTICE_TEXT))
                    is ch.fasrv.fanotes.ink.FillResult.OnInk, is ch.fasrv.fanotes.ink.FillResult.Outside ->
                        onInkNotice(InkNotice("info", ch.fasrv.fanotes.ink.FILL_TAP_NOTICE_TEXT))
                    null -> onInkNotice(InkNotice("info", ch.fasrv.fanotes.ink.FILL_TAP_NOTICE_TEXT))
                }
            }
        }
    }

    /** A tap in midpoint mode: the first tap sets A, the second marks the middle of A and B with a small cross. */
    private fun midpointTap(screenX: Float, screenY: Float) {
        val current = session ?: return
        val scale = pixelsPerPageUnit().coerceAtLeast(0.0001f).toDouble()
        val density = resources.displayMetrics.density.toDouble()
        val sheetWidth = sessionWidth()
        val sheetHeight = sessionHeight()
        val (ux, uy) = unrotate(screenX, screenY)
        val tapX = (ux - pageLeft) / scale
        val tapY = (uy - pageTop) / scale
        val snapped = ch.fasrv.fanotes.ink.midpointSnap(
            current.document.strokes, sheetWidth, sheetHeight, tapX, tapY, ch.fasrv.fanotes.ink.MIDPOINT_SNAP_DP * density / scale,
        ) ?: doubleArrayOf(tapX, tapY)
        val a = midpointA
        if (a == null) {
            midpointA = snapped
            invalidate()
            return
        }
        if (hypot(snapped[0] - a[0], snapped[1] - a[1]) < 1.0 / scale) return
        midpointA = null
        val centre = ch.fasrv.fanotes.ink.midpointOf(a[0], a[1], snapped[0], snapped[1])
        val arm = ch.fasrv.fanotes.ink.MIDPOINT_ARM_DP * density / scale
        val width = max(1.5, style.baseWidth * 0.75)
        val marks = ch.fasrv.fanotes.ink.midpointMarkArms(centre[0], centre[1], arm).map { segment ->
            InkStroke(
                listOf(
                    StrokePoint(segment[0] / sheetWidth, segment[1] / sheetHeight, 0.0, 0.5, 0.0, 0.0, "pen"),
                    StrokePoint(segment[2] / sheetWidth, segment[3] / sheetHeight, 0.0, 0.5, 0.0, 0.0, "pen"),
                ),
                width, false, style.color, purpose = "art", brush = "fineliner", opacity = 1.0, colorEffect = "solid",
            )
        }
        if (current.placeStrokes(marks, nowIso())) {
            marks.forEach { invalidateTiles(it) }
            onChanged()
        }
        invalidate()
    }

    /** Midpoint tool overlay: A, a dashed line to the pointer and a dot at the live middle. */
    private fun drawMidpointOverlay(canvas: Canvas, scale: Float) {
        val a = midpointA ?: return
        val density = resources.displayMetrics.density
        val ax = pageLeft + (a[0] * scale).toFloat()
        val ay = pageTop + (a[1] * scale).toFloat()
        hoverPaint.color = accentColor
        hoverPaint.style = Paint.Style.FILL
        canvas.drawCircle(ax, ay, 4f * density, hoverPaint)
        hoverPaint.style = Paint.Style.STROKE
        if (hoverX.isNaN() || hoverY.isNaN()) return
        val (bx, by) = unrotate(hoverX, hoverY)
        hoverPaint.style = Paint.Style.STROKE
        val keptWidth = hoverPaint.strokeWidth
        hoverPaint.strokeWidth = 1f * density
        val dash = hoverPaint.pathEffect
        hoverPaint.pathEffect = android.graphics.DashPathEffect(floatArrayOf(6f * density, 4f * density), 0f)
        canvas.drawLine(ax, ay, bx, by, hoverPaint)
        hoverPaint.pathEffect = dash
        hoverPaint.style = Paint.Style.FILL
        canvas.drawCircle((ax + bx) / 2f, (ay + by) / 2f, 3f * density, hoverPaint)
        hoverPaint.style = Paint.Style.STROKE
        hoverPaint.strokeWidth = keptWidth
    }

    /** Armed math figure / function graph: the next pen tap stamps it (Figuren, Funktionsgraph). */
    var placingFigure: ch.fasrv.fanotes.ink.FigureStampSpec? = null
    var placingGraph: ch.fasrv.fanotes.ink.GraphStampSpec? = null

    private fun beginInk(event: MotionEvent, index: Int, tool: PointerTool, identity: String?, action: String) {
        val current = session ?: return
        onPenActive(true)
        trackNib(event, index)
        val eraser = when {
            identity != null && action == "eraser" -> true
            identity != null -> inkTool == InkTool.ERASER
            else -> tool == PointerTool.ERASER || inkTool == InkTool.ERASER
        }
        val (x, y) = screenToNorm(event.getX(index), event.getY(index))
        // While a header is being placed the tap places it, even next to an existing fold arrow.
        val sectionHit = if (placingSection) null else sectionToggleAt(current.document, x, y)
        when {
            inkTool == InkTool.LASER && !eraser -> {
                lasering = true
                onLaser(event.getX(index), event.getY(index), event.eventTime, 0)
                return
            }
            !eraser && (placingFigure != null || placingGraph != null) -> {
                val stamp = placingFigure?.let { ch.fasrv.fanotes.ink.figureStampStroke(it, x, y, style) }
                    ?: placingGraph?.let { ch.fasrv.fanotes.ink.graphStampStroke(it, x, y, style) }
                if (stamp != null) {
                    current.placeStamp(stamp, nowIso())
                    if (!paintIntoTiles(current, stamp)) invalidateTiles(stamp)
                    onStroke(stamp)
                    onChanged()
                }
                onPenActive(false)
                inkPointer = MotionEvent.INVALID_POINTER_ID
            }
            !eraser && inkTool == InkTool.PEN && fillMode -> {
                fillTap(event.getX(index), event.getY(index))
                onPenActive(false)
                inkPointer = MotionEvent.INVALID_POINTER_ID
            }
            !eraser && inkTool == InkTool.PEN && midpointMode -> {
                midpointTap(event.getX(index), event.getY(index))
                onPenActive(false)
                inkPointer = MotionEvent.INVALID_POINTER_ID
            }
            !eraser && placingSymbol != null -> {
                val symbolId = placingSymbol!!
                val stamped = current.placeSymbol(x, y, style, symbolId, nowIso(), symbolSize, symbolRotation, symbolOpacity)
                invalidateTiles()
                if (stamped != null) {
                    onStroke(stamped)
                    val label = ch.fasrv.fanotes.ink.artSymbol(symbolId)?.label ?: symbolId
                    onInkNotice(ch.fasrv.fanotes.ink.InkNotice("success", ch.fasrv.fanotes.ink.symbolPlacedNotice(label)))
                }
                onChanged()
                onPenActive(false)
                inkPointer = MotionEvent.INVALID_POINTER_ID
            }
            study.active && !eraser -> {
                val (ux, uy) = unrotate(event.getX(index), event.getY(index))
                studyLastX = ux.toDouble()
                studyLastY = uy.toDouble()
                if (!study.down(studyLastX, studyLastY)) {
                    onPenActive(false)
                    inkPointer = MotionEvent.INVALID_POINTER_ID
                }
            }
            sectionHit != null && !eraser -> {
                onToggleSection(sectionHit)
                refresh()
                onPenActive(false)
                inkPointer = MotionEvent.INVALID_POINTER_ID
            }
            placingSection -> {
                placingSection = false
                sectionGuideY = Float.NaN
                val notice = onPlaceSection(y)
                onSectionChrome(false)
                if (notice.isNotEmpty()) {
                    onInkNotice(ch.fasrv.fanotes.ink.InkNotice(if (notice == ch.fasrv.fanotes.ink.SECTION_PLACE_DONE) "success" else "info", notice))
                }
                onPenActive(false)
                inkPointer = MotionEvent.INVALID_POINTER_ID
            }
            placingLink -> {
                val point = ch.fasrv.fanotes.desk.noteLinkPointOnSheet(x, y, pageFrames, sessionWidth().toDouble(), sessionHeight().toDouble())
                onPlaceLink(point.page, point.x, point.y)
                placingLink = false
                publishLinkChrome()
                onPenActive(false)
                inkPointer = MotionEvent.INVALID_POINTER_ID
            }
            // Ink selected on top of a text box or link: a drag moves the ink, a tap still opens what is below.
            !eraser && !placingNoteText && !placingText && inkTool == InkTool.LASSO && insideSelection(x, y) && opensOnTap(x, y) -> {
                beginSelectionDrag(current, x, y)
                tapBelowSelection = event.getX(index) to event.getY(index)
            }
            linkHit(x, y) != null && !eraser -> {
                linkHit(x, y)?.let { link ->
                    selectedLinkId = link.id
                    publishLinkChrome()
                    requestFocus()
                    onOpenLink(link.targetPath)
                    onPenActive(false)
                    inkPointer = MotionEvent.INVALID_POINTER_ID
                }
            }
            worksheetBoxes.firstOrNull { anchored -> hitWorksheetBox(anchored, x, y) } != null && !eraser -> {
                onEditBox(worksheetBoxes.first { anchored -> hitWorksheetBox(anchored, x, y) }.box.id)
                onPenActive(false)
                inkPointer = MotionEvent.INVALID_POINTER_ID
            }
            noteTextFieldHit(x, y) != null && !eraser -> {
                tapNoteTextField(event.getX(index), event.getY(index))
                onPenActive(false)
                inkPointer = MotionEvent.INVALID_POINTER_ID
            }
            placingNoteText && !eraser -> {
                val result = ch.fasrv.fanotes.desk.commitArmedTextFieldTap(
                    armed = true,
                    x = x,
                    y = y,
                    frames = pageFrames,
                    sourceWidth = sessionWidth(),
                    sourceHeight = sessionHeight(),
                    existing = noteTextFields,
                    fontSize = noteTextFontSize,
                )
                val placed = result.placed
                val limit = result.message
                if (placed != null) onPlaceTextField(placed)
                else if (!limit.isNullOrEmpty()) onTextFieldMessage(limit)
                onPenActive(false)
                inkPointer = MotionEvent.INVALID_POINTER_ID
            }
            placingText && !eraser -> {
                val placements = currentPlacements(pixelsPerPageUnit())
                worksheetPlacements = placements
                val width = sessionWidth()
                val height = sessionHeight()
                val frame = placements.firstOrNull { pointOnFrame(x, y, it, width, height) != null }
                if (frame != null) {
                    val local = pointOnFrame(x, y, frame, width, height)
                    if (local != null) {
                        onPlaceBox(frame.id, frame.page, local.first, local.second)
                        armWorksheetText(false)
                    }
                }
                onPenActive(false)
                inkPointer = MotionEvent.INVALID_POINTER_ID
            }
            (inkTool == InkTool.LASSO || inkTool == InkTool.SELECT) && rotateHandleHit(event.getX(index), event.getY(index)) -> {
                beginSelectionTurn(current, x, y)
            }
            // Inside the selection a drag moves it (as on the desktop, and as the hint says); outside it starts a new lasso.
            inkTool == InkTool.LASSO && insideSelection(x, y, tool == PointerTool.FINGER) -> beginSelectionDrag(current, x, y)
            inkTool == InkTool.LASSO -> {
                lassoing = true
                lassoPoints.clear()
                lassoPoints += StrokePoint(x, y, 0.0, 0.0, 0.0, 0.0, "pen")
            }
            eraser -> {
                erasing = true
                current.beginErase()
                if (current.eraseSamples(listOf(point(event, index, x, y)), eraserRadius(), nowIso())) current.erasedBounds?.let { dropTilesIn(it) }
                erasePdfMarks(event.getX(index), event.getY(index))
                edited()
            }
            placingHighlight -> {
                highlighting = true
                highlightStartX = x
                highlightStartY = y
                highlightEndX = x
                highlightEndY = y
            }
            inkTool == InkTool.SELECT -> {
                selecting = true
                movingSelection = hitSelection(x, y)
                selectionDragged = true
                if (movingSelection) current.beginMove()
                anchorX = x
                anchorY = y
                selectRect = floatArrayOf(x.toFloat(), y.toFloat(), x.toFloat(), y.toFloat())
            }
            else -> {
                shapeSnapped = false
                didShapeSnap = false
                shapeWatch.begin(SystemClock.uptimeMillis())
                clearShapeWatch()
                val raw = pageNorm(event.getX(index), event.getY(index))
                val hit = snapToDraftingTools(raw.first, raw.second, visibleTools(), sessionWidth(), sessionHeight(), null, sheetDisplay())
                snapLock = hit?.let { DraftingSnapLock(it.kind, it.edgeIndex) }
                strokeOnGuide = hit != null
                current.beginStroke()
                penGeneration = current.generation
                addGrownSample(current, penSample(event, index))
            }
        }
        predictor?.record(event)
        invalidate()
    }

    private fun moveInk(event: MotionEvent, index: Int) {
        val current = session ?: return
        if (lasering) {
            // Screen-space only: the page is not redrawn for a laser sample.
            for (h in 0 until event.historySize) {
                onLaser(event.getHistoricalX(index, h), event.getHistoricalY(index, h), event.getHistoricalEventTime(h), 1)
            }
            onLaser(event.getX(index), event.getY(index), event.eventTime, 1)
            return
        }
        trackNib(event, index)
        predictor?.record(event)
        if (study.dragging) {
            val (ux, uy) = unrotate(event.getX(index), event.getY(index))
            studyLastX = ux.toDouble()
            studyLastY = uy.toDouble()
            study.move(studyLastX, studyLastY)
            return
        }
        val history = event.historySize
        if (highlighting) {
            val (x, y) = screenToNorm(event.getX(index), event.getY(index))
            highlightEndX = x
            highlightEndY = y
        } else if (lassoing) {
            val (x, y) = screenToNorm(event.getX(index), event.getY(index))
            lassoPoints += StrokePoint(x, y, 0.0, 0.0, 0.0, 0.0, "pen")
        } else if (rotatingSelection) {
            val pivot = rotatePivot ?: return
            val (x, y) = screenToNorm(event.getX(index), event.getY(index))
            val raw = ch.fasrv.fanotes.ink.SelectionRotate.normalize(current.selectionAngleAt(x, y, pivot) - rotateStartAngle)
            // No Shift on a tablet: the angle clicks onto 15 degree steps within 3 degrees.
            val snapped = ch.fasrv.fanotes.ink.SelectionRotate.snap(raw)
            val degrees = if (abs(raw - snapped) < 3.0 || abs(abs(raw - snapped) - 360.0) < 3.0) snapped else raw
            if (current.rotateSelectionTo(degrees, pivot, nowIso())) {
                rotateShown = degrees
                invalidateTiles()
                onChanged()
            }
        } else if (erasing) {
            val samples = ArrayList<StrokePoint>(history + 1)
            for (h in 0 until history) samples += point(event, index, historical = h)
            samples += point(event, index)
            if (current.eraseSamples(samples, eraserRadius(), nowIso())) {
                current.erasedBounds?.let { dropTilesIn(it) }
                edited()
            }
            erasePdfMarks(event.getX(index), event.getY(index))
        } else if (selecting) {
            val (x, y) = screenToNorm(event.getX(index), event.getY(index))
            if (movingSelection) {
                if (!selectionDragged) {
                    val scale = pixelsPerPageUnit()
                    if (hypot((x - anchorX) * sessionWidth() * scale, (y - anchorY) * sessionHeight() * scale) < (if (inkIsFinger) FINGER_DRAG_SLOP_DP else SELECTION_DRAG_SLOP_DP) * resources.displayMetrics.density) return
                    selectionDragged = true
                }
                current.moveSelection(x - anchorX, y - anchorY, nowIso())
                anchorX = x
                anchorY = y
                invalidateTiles()
                onChanged()
            } else {
                selectRect = floatArrayOf(anchorX.toFloat(), anchorY.toFloat(), x.toFloat(), y.toFloat())
            }
        } else {
            if (!shapeSnapped) {
                for (h in 0 until history) addPenSample(current, event, index, h)
                val previous = current.livePoints.lastOrNull()
                val (samplePoint, accepted) = addPenSample(current, event, index)
                if (accepted) onPenSample(samplePoint.x, samplePoint.y)
                val distance = if (previous == null) 1.0 else {
                    hypot(
                        (samplePoint.x - previous.x) * sessionWidth(),
                        (samplePoint.y - previous.y) * sessionHeight(),
                    )
                }
                armShapeWatch(distance)
                predicted = if (shapeSnapped) emptyList() else predict(event)
            }
        }
        invalidate()
    }

    private fun finishInk(cancel: Boolean) {
        val current = session ?: return
        predicted = emptyList()
        snapLock = null
        onPenActive(false)
        fingerHoldsSelection = false
        val below = tapBelowSelection
        tapBelowSelection = null
        if (lasering) {
            lasering = false
            onLaser(Float.NaN, Float.NaN, SystemClock.uptimeMillis(), 2)
            return
        }
        if (study.dragging) {
            study.up(studyLastX, studyLastY, cancel)
            return
        }
        if (highlighting) {
            highlighting = false
            if (!cancel) commitHighlight()
            invalidate()
            return
        }
        if (lassoing) {
            lassoing = false
            val tapped = lassoPoints.firstOrNull()?.takeIf { !cancel && lassoWasTap() }?.let { tappedStroke(current, it.x, it.y, inkIsFinger) }
            current.selectIndices(if (tapped != null) setOf(tapped) else lassoHits(current.document.strokes, lassoPoints.toList()))
            lassoPoints.clear()
            val found = current.selection.isNotEmpty()
            onInkNotice(
                ch.fasrv.fanotes.ink.InkNotice(
                    "info",
                    if (found) ch.fasrv.fanotes.ink.SELECT_DRAG_NOTICE else ch.fasrv.fanotes.ink.SELECT_EMPTY_NOTICE,
                ),
            )
            onSelection(current.selection.size)
            invalidateTiles()
            invalidate()
            return
        }
        when {
            erasing -> {
                erasing = false
                pdfText.endErase()
                val before = current.document.strokes.size
                // Rubbed out by a palm: what it took comes back.
                if (cancel) {
                    if (current.cancelErase(nowIso())) {
                        invalidateTiles()
                        edited()
                    }
                } else current.endErase()
                val removed = before - current.document.strokes.size
                if (removed > 0) onErased(removed)
            }
            rotatingSelection -> {
                if (cancel && inkIsFinger && rotateShown != 0.0) takeBackHeldInk(current)
                rotatingSelection = false
                rotatePivot = null
                current.endMove()
                onSelection(current.selection.size)
                invalidateTiles()
            }
            selecting -> {
                selecting = false
                if (!movingSelection) {
                    val rect = selectRect
                    if (rect != null) {
                        val left = min(rect[0], rect[2]).toDouble()
                        val top = min(rect[1], rect[3]).toDouble()
                        val width = abs(rect[2] - rect[0]).toDouble()
                        val height = abs(rect[3] - rect[1]).toDouble()
                        if (width < 0.012 || height < 0.012) {
                            current.clearSelection()
                            onInkNotice(ch.fasrv.fanotes.ink.InkNotice("info", ch.fasrv.fanotes.ink.SELECT_HINT_NOTICE))
                        } else {
                            current.selectRect(ch.fasrv.fanotes.ink.NormalizedRect(left, top, width, height))
                            onInkNotice(
                                ch.fasrv.fanotes.ink.InkNotice(
                                    "info",
                                    if (current.selection.isEmpty()) ch.fasrv.fanotes.ink.SELECT_EMPTY_NOTICE else ch.fasrv.fanotes.ink.SELECT_DRAG_NOTICE,
                                ),
                            )
                        }
                    }
                }
                val moved = movingSelection && selectionDragged
                if (moved && cancel && inkIsFinger && inkTool == InkTool.LASSO) takeBackHeldInk(current)
                if (movingSelection) current.endMove()
                movingSelection = false
                selectRect = null
                onSelection(current.selection.size)
                invalidateTiles()
                if (below != null && !moved && !cancel) openAt(below.first, below.second)
            }
            cancel -> {
                shapeSnapped = false
                didShapeSnap = false
                clearShapeWatch()
                current.cancelStroke()
            }
            else -> {
                val profile = shapeSnapProfile(shapeSnapSensitivity)
                val heldLongEnough = SystemClock.uptimeMillis() - shapeWatch.lastMoveAtMs >= profile.dwellMs
                clearShapeWatch()
                if (heldLongEnough && !shapeSnapped) trySnapLive()
                val tookShape = didShapeSnap
                shapeSnapped = false
                val live = current.livePoints
                val scribble = if (inkTool == InkTool.PEN && style.purpose != "art" && live.size >= 8) {
                    detectScribbleEraseOverHandwriting(
                        InkStroke(live, style.baseWidth, style.pressureEnabled, style.color, brush = style.brush),
                        current.document.strokes,
                        sessionWidth(),
                        sessionHeight(),
                        scribbleSensitivity,
                    )
                } else {
                    null
                }
                if (scribble != null && current.dropStrokes(scribble.indexes.toSet(), nowIso())) {
                    current.cancelStroke()
                    invalidateTiles()
                    onErased(scribble.indexes.size)
                    onChanged()
                    if (!scribbleHintShown) {
                        scribbleHintShown = true
                        onInkNotice(InkNotice("success", SCRIBBLE_ERASE_NOTICE_TEXT))
                    }
                } else {
                    val strokes = current.endStrokeOnThePaper(style, nowIso(), pageStays())
                    if (strokes.isNotEmpty()) {
                        if (strokes.size > 1 || !paintIntoTiles(current, strokes[0])) strokes.forEach(::invalidateTiles)
                        strokes.forEach(onStroke)
                        edited()
                        if (tookShape) onInkNotice(InkNotice("success", FORM_TAKEN_NOTICE_TEXT))
                    }
                }
            }
        }
        invalidate()
    }

    /**
     * The pen lands while fingers are on the sheet: they are the hand that holds it. A stroke one of them draws is dropped, and
     * until they lift they move, turn and tap nothing: a palm that slid along with the pen moved the page in one jump after it.
     */
    private fun penTakesOver(event: MotionEvent) {
        if (inkPointer != MotionEvent.INVALID_POINTER_ID && inkIsFinger) {
            finishInk(true)
            inkPointer = MotionEvent.INVALID_POINTER_ID
        }
        guideDrag = null
        finishSheetDrag(event, false)
        tapStart.clear()
        tapMaxFingers = 0
        navTap = false
        if (fingers.isEmpty()) return
        val pinched = fingers.size >= 2
        fingers.clear()
        velocity?.recycle()
        velocity = null
        // Ends the detector's long press, which would select below the palm.
        val end = MotionEvent.obtain(event).also { it.action = MotionEvent.ACTION_CANCEL }
        gestures.onTouchEvent(end)
        end.recycle()
        if (pinched) settleZoom()
    }

    private fun moveFingers(event: MotionEvent) {
        if (fingers.size >= 2) {
            var index = 0
            while (index < event.pointerCount) {
                val id = event.getPointerId(index)
                if (id in fingers) fingers[id] = event.getX(index) to event.getY(index)
                index += 1
            }
            val span = fingerSpan().coerceAtLeast(1f)
            val ratio = span / pinchStart.coerceAtLeast(1f)
            val next = clampZoom(ch.fasrv.fanotes.desk.pinchZoom(pinchZoom.toDouble(), ratio.toDouble(), zoomSpeed).toFloat())
            val (cx, cy) = fingerCentroid()
            val before = screenToNorm(cx, cy)
            zoom = next
            val afterScale = pixelsPerPageUnit()
            pageLeft = cx - (before.first * sessionWidth() * afterScale).toFloat()
            pageTop = cy - (before.second * sessionHeight() * afterScale).toFloat()
        } else if (fingers.size == 1) {
            val id = fingers.keys.first()
            val index = event.findPointerIndex(id)
            val old = fingers[id]
            if (old != null && index >= 0) {
                pageLeft += event.getX(index) - old.first
                pageTop += event.getY(index) - old.second
                clampPan()
                fingers[id] = event.getX(index) to event.getY(index)
            }
        }
        invalidate()
        publishCamera()
    }

    private fun maybeSwipe(event: MotionEvent): Boolean {
        if (!ch.fasrv.fanotes.input.swipeNoteAllowed(peakFingers)) return false
        val direction = ch.fasrv.fanotes.desk.swipeDirection(event.getX(event.actionIndex) - navTapX, event.getY(event.actionIndex) - navTapY)
        val history = direction?.let { ch.fasrv.fanotes.desk.paperEdgeHistory(navTapX, width.toFloat(), it) }
        if (history != null) {
            onEdgeHistory(history)
            return true
        }
        val tracker = velocity ?: return false
        tracker.computeCurrentVelocity(1000)
        val vx = tracker.xVelocity
        val vy = tracker.yVelocity
        if (zoom > 1.15f) return false
        if (abs(vx) < 900f || abs(vx) < abs(vy) * 1.3f) return false
        onSwipeNote(if (vx < 0) 1 else -1)
        return true
    }

    /** A stationary finger tap on a paper task box checks that source line. */
    private fun tryTogglePaperTask(x: Float, y: Float): Boolean {
        if (!showMarkdown || markdown.isBlank()) return false
        val scale = pixelsPerPageUnit()
        if (scale <= 0f) return false
        val point = unrotated(x, y)
        val originX = (session?.document?.originX ?: 0.0).toFloat()
        val originY = (session?.document?.originY ?: 0.0).toFloat()
        val textX = point.first - pageLeft - (TEXT_PAD_X + originX) * scale
        val textY = point.second - pageTop - (TEXT_PAD_Y + originY) * scale
        if (textX < -8f || textY < 0f) return false
        textPaint.textSize = editorFontPx * scale
        textPaint.typeface = editorTypeface
        val taskBox = ch.fasrv.fanotes.desk.paperTaskBox(editorFontPx * scale)
        val boxWidth = taskBox.size + taskBox.gap
        var top = 0f
        for (block in paperBlocks(scale)) {
            when (block) {
                is PaperBlock.Text -> {
                    val bottom = top + block.layout.height
                    if (textY >= top && textY < bottom) {
                        val visual = block.layout.getLineForVertical((textY - top).toInt().coerceAtLeast(0))
                        val offset = block.layout.getLineStart(visual)
                        var paragraph = -1
                        for (index in block.paragraphStarts.indices) {
                            if (block.paragraphStarts[index] <= offset) paragraph = index
                        }
                        val source = block.taskSources.getOrNull(paragraph) ?: -1
                        if (paragraph >= 0 && source >= 0 && block.layout.getLineStart(visual) == block.paragraphStarts[paragraph]) {
                            val boxLeft = block.layout.getPrimaryHorizontal(block.paragraphStarts[paragraph])
                            if (textX >= boxLeft - 8f && textX <= boxLeft + boxWidth) {
                                onTogglePaperTask(source)
                                return true
                            }
                        }
                        return false
                    }
                    top = bottom
                }
                is PaperBlock.Table -> {
                    var height = 10f * scale
                    block.rowHeights.forEach { height += it }
                    top += height
                }
                is PaperBlock.Image -> top += block.frameHeight + 24f * scale
                is PaperBlock.Study -> top += block.height
            }
        }
        return false
    }

    /** A stationary finger tap on a rendered link opens that note or address. */
    private fun tryFollowPaperLink(x: Float, y: Float): Boolean {
        if (!showMarkdown || markdown.isBlank()) return false
        val scale = pixelsPerPageUnit()
        if (scale <= 0f) return false
        val point = unrotated(x, y)
        val originX = (session?.document?.originX ?: 0.0).toFloat()
        val originY = (session?.document?.originY ?: 0.0).toFloat()
        val textX = point.first - pageLeft - (TEXT_PAD_X + originX) * scale
        val textY = point.second - pageTop - (TEXT_PAD_Y + originY) * scale
        if (textX < -8f || textY < 0f) return false
        var top = 0f
        for (block in paperBlocks(scale)) {
            when (block) {
                is PaperBlock.Text -> {
                    val bottom = top + block.layout.height
                    if (textY >= top && textY < bottom) {
                        val localY = (textY - top).toInt().coerceAtLeast(0)
                        val visual = block.layout.getLineForVertical(localY)
                        val lineStart = block.layout.getLineStart(visual)
                        val lineEnd = block.layout.getLineEnd(visual)
                        val offset = block.layout.getOffsetForHorizontal(visual, textX.coerceAtLeast(0f))
                        val link = block.links.lastOrNull { candidate ->
                            ch.fasrv.fanotes.desk.paperLinkTarget(offset, listOf(candidate)) != null &&
                                candidate.start < lineEnd && candidate.end > lineStart
                        } ?: return false
                        val start = link.start.coerceIn(lineStart, lineEnd)
                        val end = link.end.coerceIn(start, lineEnd)
                        val left = block.layout.getPrimaryHorizontal(start)
                        val right = if (end <= start) left + 8f else block.layout.getPrimaryHorizontal(end)
                        if (textX < left - 4f || textX > right + 4f) return false
                        val followed = ch.fasrv.fanotes.desk.followedTarget(link.target) ?: return false
                        onFollowMarkdown(followed.target, followed.web, followed.anchor)
                        return true
                    }
                    top = bottom
                }
                is PaperBlock.Table -> {
                    var height = 10f * scale
                    block.rowHeights.forEach { height += it }
                    top += height
                }
                is PaperBlock.Image -> top += block.frameHeight + 24f * scale
                is PaperBlock.Study -> top += block.height
            }
        }
        return false
    }

    /** A stationary tap on a drawn study block opens its editor (sorting board, definition cards) or the hint. */
    private fun tryOpenStudyBlock(x: Float, y: Float): Boolean {
        if (!showMarkdown || markdown.isBlank() || !markdown.contains("fanotes-")) return false
        val scale = pixelsPerPageUnit()
        if (scale <= 0f) return false
        val point = unrotated(x, y)
        val originX = (session?.document?.originX ?: 0.0).toFloat()
        val originY = (session?.document?.originY ?: 0.0).toFloat()
        val textX = point.first - pageLeft - (TEXT_PAD_X + originX) * scale
        val textY = point.second - pageTop - (TEXT_PAD_Y + originY) * scale
        if (textX < -8f || textY < 0f || textX > TEXT_COLUMN * scale + 8f) return false
        var top = 0f
        for (block in paperBlocks(scale)) {
            val height = when (block) {
                is PaperBlock.Text -> block.layout.height.toFloat()
                is PaperBlock.Table -> block.rowHeights.sum() + 10f * scale
                is PaperBlock.Image -> block.frameHeight + 24f * scale
                is PaperBlock.Study -> block.height
            }
            if (textY >= top && textY < top + height) {
                if (block !is PaperBlock.Study) return false
                onStudyBlock(block.kindId, block.index)
                return true
            }
            top += height
        }
        return false
    }

    private fun unrotated(x: Float, y: Float): Pair<Float, Float> {
        if (rotation == 0f) return x to y
        val cx = width / 2f
        val cy = height / 2f
        val radians = Math.toRadians(-rotation.toDouble())
        val cosine = cos(radians)
        val sine = sin(radians)
        val dx = x - cx
        val dy = y - cy
        return (cx + (dx * cosine - dy * sine)).toFloat() to (cy + (dx * sine + dy * cosine)).toFloat()
    }

    private fun predict(event: MotionEvent): List<StrokePoint> {
        // MotionPredictor wants an absolute uptime in nanoseconds, a frame ahead of this sample.
        val futureNanos = event.eventTime * 1_000_000L + 16_000_000L
        val predictedEvent = predictor?.predict(futureNanos) ?: return emptyList()
        predictedEvent.use { motion ->
            if (motion.pointerCount == 0) return emptyList()
            val raw = pageNorm(motion.x, motion.y)
            val snapped = snapPen(raw.first, raw.second)
            val ahead = point(motion, 0, snapped.first, snapped.second, predicted = true)
            // On the compass the predicted tail follows the arc too, like the stored stroke will.
            return compassGap(session?.livePoints.orEmpty(), ahead) + ahead
        }
    }

    private var bandsKey: Any? = null
    private var bandsWidth = 0.0
    private var bandsHeight = 0.0
    private var bandsCache: List<ch.fasrv.fanotes.ink.SectionGeometry> = emptyList()

    /**
     * The band geometry, read again only when the stored sections (a new value on every section edit) or the sheet
     * size change: drawing and every pen-down ask for it, and a read parses the hidden ink of every folded body.
     */
    private fun sectionBands(document: ch.fasrv.fanotes.ink.InkDocument): List<ch.fasrv.fanotes.ink.SectionGeometry> {
        val key = document.extras["sections"] ?: return emptyList()
        if (key !== bandsKey || document.sourceWidth != bandsWidth || document.sourceHeight != bandsHeight) {
            bandsCache = ch.fasrv.fanotes.ink.sectionGeometry(document)
            bandsKey = key
            bandsWidth = document.sourceWidth
            bandsHeight = document.sourceHeight
        }
        return bandsCache
    }

    /**
     * The fold arrow under a tap. The geometry is the desktop's (sheet px); the tap target is at least
     * [ch.fasrv.fanotes.desk.TOUCH_TARGET_DP] on screen, so it stays easy to hit when zoomed out.
     */
    private fun sectionToggleAt(document: ch.fasrv.fanotes.ink.InkDocument, x: Double, y: Double): String? {
        val bands = sectionBands(document)
        if (bands.isEmpty()) return null
        val perSheetPx = pixelsPerPageUnit().toDouble().coerceAtLeast(1e-6)
        val targetPx = ch.fasrv.fanotes.desk.TOUCH_TARGET_DP * resources.displayMetrics.density / perSheetPx
        val slopPx = max(0.0, (targetPx - ch.fasrv.fanotes.ink.SECTION_TOGGLE_PX) / 2.0)
        val slopX = slopPx / document.sourceWidth.coerceAtLeast(1.0)
        val slopY = slopPx / document.sourceHeight.coerceAtLeast(1.0)
        return ch.fasrv.fanotes.ink.sectionToggleAt(bands, x, y, slopX, slopY)
    }

    /**
     * Section bands as the desktop lays them out (`sectionGeometry`): the header between the band's left and right
     * edge, the fold arrow 14 px in from its left edge, the typed title, the body rail and the band edges.
     */
    private fun drawSectionBands(canvas: Canvas, document: ch.fasrv.fanotes.ink.InkDocument, scale: Float) {
        val bands = sectionBands(document)
        if (bands.isEmpty()) return
        val sheetW = document.sourceWidth * scale
        val sheetH = document.sourceHeight * scale
        fun sx(value: Double) = pageLeft + (value * sheetW).toFloat()
        fun sy(value: Double) = pageTop + (value * sheetH).toFloat()
        val line = scale.coerceAtLeast(1f)
        val ink = Color.parseColor("#252630")
        for (band in bands) {
            val sub = band.parentId != null
            ruling.color = accentColor
            ruling.alpha = if (band.collapsed) 46 else if (sub) 52 else 34
            canvas.drawRect(sx(band.header.left), sy(band.header.top), sx(band.header.right), sy(band.header.bottom), ruling)
            ruling.alpha = 90
            canvas.drawRect(sx(band.header.left), sy(band.header.top), sx(band.header.right), sy(band.header.top) + line, ruling)
            canvas.drawRect(sx(band.header.left), sy(band.header.bottom) - line, sx(band.header.right), sy(band.header.bottom), ruling)
            if (sub) canvas.drawRect(sx(band.header.left), sy(band.header.top), sx(band.header.left) + 3f * line, sy(band.header.bottom), ruling)
            band.body?.let { body ->
                ruling.alpha = 70
                val top = sy(body.top)
                val bottom = sy(body.bottom)
                if (band.left > 0.0) canvas.drawRect(sx(band.left) - line, top, sx(band.left) + line, bottom, ruling)
                canvas.drawRect(sx(band.right) - line, top, sx(band.right) + line, bottom, ruling)
                ruling.alpha = 60
                canvas.drawRect(sx(band.railX), top, sx(band.railX) + 2f * line, bottom, ruling)
            }
            val toggle = band.toggle
            val arrowSize = ((toggle.bottom - toggle.top) * sheetH).toFloat() * 0.8f
            textPaint.color = accentColor
            textPaint.textSize = arrowSize
            val arrow = if (band.collapsed) "▸" else "▾"
            val arrowX = (sx(toggle.left) + sx(toggle.right)) / 2f - textPaint.measureText(arrow) / 2f
            canvas.drawText(arrow, arrowX, (sy(toggle.top) + sy(toggle.bottom)) / 2f + arrowSize * 0.35f, textPaint)
            val title = band.title.trim()
            if (title.isNotEmpty()) {
                val field = band.titleField
                textPaint.color = ink
                textPaint.textSize = ((if (sub) 18.0 else 22.0) * scale).toFloat()
                canvas.save()
                canvas.clipRect(sx(field.left), sy(band.header.top), sx(field.right), sy(band.header.bottom))
                canvas.drawText(title, sx(field.left), (sy(band.header.top) + sy(band.header.bottom)) / 2f + textPaint.textSize * 0.35f, textPaint)
                canvas.restore()
            }
        }
        textPaint.color = ink
    }

    override fun onDraw(canvas: Canvas) {
        canvas.save()
        canvas.clipRect(0f, 0f, width.toFloat(), height.toFloat())
        if (workspaceKind == "clean") canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), desk)
        canvas.save()
        if (rotation != 0f) canvas.rotate(rotation, width / 2f, height / 2f)
        val current = session ?: run {
            canvas.restore()
            canvas.restore()
            return
        }
        val scale = pixelsPerPageUnit()
        val nextCache = ch.fasrv.fanotes.desk.nextCacheScale(cacheScale, scale)
        // During a pinch the tiles are only scaled; they are drawn sharper once the fingers lift (settleZoom), not
        // dropped and rasterized again on every frame the zoom grows.
        if (cacheScale <= 0f || (nextCache > cacheScale + 0.01f && fingers.size < 2)) {
            val hadTiles = tiles.isNotEmpty()
            cacheScale = nextCache
            if (hadTiles && !ch.fasrv.fanotes.desk.inkMoveAllocatesFullPage) invalidateTiles()
        }
        val placements = currentPlacements(scale)
        worksheetPlacements = placements
        val cover = placements.maxOfOrNull { it.top + it.height + 36.0 } ?: 0.0
        val pageWidth = (current.document.sourceWidth * scale).toFloat()
        val pageHeight = (max(current.document.sourceHeight, cover) * scale).toFloat()
        canvas.drawRect(pageLeft, pageTop, pageLeft + pageWidth, pageTop + pageHeight, paper)
        val worksheets = backdrop.any { it.worksheetId.isNotEmpty() }
        if (backdrop.isEmpty() || worksheets) drawRuling(canvas, current.document.paperStyle, (current.document.sourceWidth * scale).toFloat(), (current.document.sourceHeight * scale).toFloat(), scale)
        drawBackdrop(canvas, scale, placements)
        if (!sheetOnly) drawSheetSelection(canvas, scale, placements)
        if (pageFrames.isNotEmpty()) pdfText.drawMarks(canvas, -height.toFloat(), 2f * height)
        if (showMarkdown && markdown.isNotBlank()) drawMarkdown(canvas, scale)
        if (sheetOnly) drawFreshStrokes(canvas, current, scale) else drawTiles(canvas, current, scale)
        val live = if (sheetOnly) emptyList() else current.livePoints
        if (live.isNotEmpty()) {
            val points = ch.fasrv.fanotes.ink.joinedPoints(live, predicted)
            val liveStroke = styled(points)
            val pieces = onThePaper(points)
            if (pieces.singleOrNull() === points && liveLayers.supports(canvas, liveStroke, rotation)) {
                liveLayers.draw(canvas, inkPaint, liveStroke, live.size, pageLeft, pageTop, sessionWidth(), sessionHeight(), scale, strokeSmoothing.toDouble(), parseColor(liveStroke.color))
            } else {
                if (!liveLayers.isEmpty) liveLayers.clear()
                canvas.save()
                canvas.translate(pageLeft, pageTop)
                for (piece in pieces) drawStroke(canvas, if (piece === points) liveStroke else styled(piece), scale)
                canvas.restore()
            }
        } else if (!liveLayers.isEmpty) {
            liveLayers.clear()
        }
        hoverPaint.color = accentColor
        selectPaint.color = accentColor
        if (!sheetOnly) {
            current.selection.forEach { index -> current.document.strokes.getOrNull(index)?.let { drawSelection(canvas, it, scale) } }
            drawRotateHandle(canvas)
        }
        selectRect?.takeIf { !sheetOnly }?.let { rect ->
            val (x1, y1) = normToScreen(rect[0].toDouble(), rect[1].toDouble())
            val (x2, y2) = normToScreen(rect[2].toDouble(), rect[3].toDouble())
            canvas.drawRect(min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2), selectPaint)
        }
        if (sheetOnly) {
            // Neither eraser nor pen ring: they are tools, not the page.
        } else if (erasing && !nibX.isNaN()) {
            hoverPaint.style = Paint.Style.STROKE
            hoverPaint.strokeWidth = 1.5f * resources.displayMetrics.density
            canvas.drawCircle(nibX, nibY, eraserRadius().toFloat() * scale, hoverPaint)
        } else {
            val ring = penRingPoint
            if (ring != null) {
                hoverPaint.style = Paint.Style.STROKE
                canvas.drawCircle(ring.x, ring.y, 8f * resources.displayMetrics.density, hoverPaint)
            }
        }
        if (midpointMode && !sheetOnly) drawMidpointOverlay(canvas, scale)
        drawSectionBands(canvas, current.document, scale)
        if (placingSection && !sheetOnly && !sectionGuideY.isNaN()) {
            val guide = pageTop + (sectionGuideY * current.document.sourceHeight * scale).toFloat()
            ruling.color = accentColor
            ruling.alpha = 180
            canvas.drawLine(pageLeft, guide, pageLeft + pageWidth, guide, ruling)
            textPaint.color = accentColor
            textPaint.textSize = 14f * resources.displayMetrics.density
            canvas.drawText(ch.fasrv.fanotes.ink.SECTION_GUIDE_LABEL, pageLeft + 12f, guide - 6f, textPaint)
            textPaint.color = Color.parseColor("#252630")
        }
        val shownArea = canvas.clipBounds
        shownNoteTextFields.forEach { field ->
            if (field.id == activeNoteTextFieldId) return@forEach
            // Below the screen: not laid out. Every step of a pinch changes the width and with it every layout.
            if (noteTextTop(field) > shownArea.bottom) return@forEach
            val box = noteTextBox(field, scale) ?: return@forEach
            textBoxes.draw(canvas, box.second, field, box.first.x, box.first.y, resources.displayMetrics.density, ch.fasrv.fanotes.desk.ChromeText.ui("Text eingeben …"), noteTextFontPx(field, scale))
        }
        linkMarks.forEach { link ->
            val sheet = ch.fasrv.fanotes.desk.noteLinkToSheet(link, pageFrames, sessionWidth().toDouble(), sessionHeight().toDouble())
            val (sx, sy) = normToScreen(sheet.first, sheet.second)
            val appearance = ch.fasrv.fanotes.desk.noteLinkAppearanceToken(link.style)
            if (appearance != "text") {
                canvas.drawCircle(sx, sy, 10f * resources.displayMetrics.density, hoverPaint)
            }
            if (appearance != "symbol") {
                textPaint.color = accentColor
                textPaint.textSize = 14f * resources.displayMetrics.density
                canvas.drawText(link.label.ifBlank { "Notiz" }, sx + if (appearance == "text") 0f else 14f, sy + 6f, textPaint)
                textPaint.color = Color.parseColor("#252630")
            }
        }
        if (!sheetOnly) drawHighlights(canvas)
        worksheetBoxes.forEach { anchored ->
            if (anchored.box.id == activeWorksheetBoxId) return@forEach
            val place = worksheetPlacements.firstOrNull { it.id == anchored.worksheetId && it.page == anchored.box.page.coerceAtLeast(1) } ?: return@forEach
            val sheet = ch.fasrv.fanotes.desk.boxOnFrame(anchored.box, place, sessionWidth(), sessionHeight())
            val (sx, sy) = normToScreen(sheet.first, sheet.second)
            val boxWidth = (anchored.box.width * place.width * scale).toFloat().coerceAtLeast(48f * scale)
            val fontSize = (anchored.box.fontSize * scale).toFloat().coerceAtLeast(12f)
            val chars = ch.fasrv.fanotes.desk.worksheetCharsPerLine(boxWidth, fontSize, scale)
            val lines = ch.fasrv.fanotes.desk.wrapBoxLines(anchored.box.text.ifEmpty { "Text" }, chars)
            val lineHeight = fontSize * 1.35f
            val boxHeight = ch.fasrv.fanotes.desk.worksheetCardHeightPx(anchored.box.text, boxWidth, fontSize, scale)
            val top = sy
            cardFill.color = Color.argb(184, 255, 255, 255)
            canvas.drawRect(sx, top, sx + boxWidth, sy + boxHeight, cardFill)
            cardEdge.strokeWidth = max(1f, scale * 0.6f)
            canvas.drawRect(sx, top, sx + boxWidth, sy + boxHeight, cardEdge)
            cardFill.color = Color.WHITE
            textPaint.color = if (anchored.box.text.isEmpty()) Color.parseColor("#747887") else Color.parseColor("#202333")
            textPaint.textSize = fontSize
            var baseline = top + 6f * scale + fontSize
            for (line in lines) {
                canvas.drawText(line, sx + 6f * scale, baseline, textPaint)
                baseline += lineHeight
            }
            textPaint.color = Color.parseColor("#252630")
        }
        study.draw(canvas)
        if (!sheetOnly) pdfText.drawSelection(canvas)
        if (lassoPoints.size > 1 && !sheetOnly) {
            val path = Path()
            val first = lassoPoints.first()
            val (sx, sy) = normToScreen(first.x, first.y)
            path.moveTo(sx, sy)
            lassoPoints.drop(1).forEach { point ->
                val (px, py) = normToScreen(point.x, point.y)
                path.lineTo(px, py)
            }
            canvas.drawPath(path, selectPaint)
        }
        if (!sheetOnly) {
            drawGuides(canvas)
            drawWorksheetBoxChrome(canvas)
        }
        canvas.restore()
        canvas.restore()
    }

    /** True while [paintSheet] runs: the page as it is, without selection, handles, guides and tools. */
    private var sheetOnly = false
    private var sheetPdfPages: Map<Int, Bitmap> = emptyMap()

    /** A PDF page (1-based) on the sheet and its width in view px. */
    class ShownPdfPage(val store: PdfPageStore, val page: Int, val widthPx: Float)

    /** The PDF pages that lie in a rectangle of this view; they are rendered again for a sharp picture. */
    fun pdfPagesAt(area: RectF): List<ShownPdfPage> {
        val store = backdrop.firstOrNull()?.pdf ?: return emptyList()
        val scale = pixelsPerPageUnit()
        val corners = listOf(unrotate(area.left, area.top), unrotate(area.right, area.top), unrotate(area.left, area.bottom), unrotate(area.right, area.bottom))
        val box = RectF(corners.minOf { it.first }, corners.minOf { it.second }, corners.maxOf { it.first }, corners.maxOf { it.second })
        return backdrop.filter { slice ->
            val left = pageLeft + slice.leftPagePx * scale
            val top = pageTop + slice.topPagePx * scale
            RectF.intersects(box, RectF(left, top, left + slice.widthPagePx * scale, top + slice.heightPagePx * scale))
        }.map { ShownPdfPage(store, it.page, it.widthPagePx * scale) }
    }

    /**
     * Paints the page into [canvas] the way this view shows it, for a picture of a selected area: strokes are drawn from
     * their points instead of the screen tiles and PDF pages from [pdfPages], so a canvas scaled up stays sharp.
     */
    fun paintSheet(canvas: Canvas, pdfPages: Map<Int, Bitmap>) {
        sheetOnly = true
        sheetPdfPages = pdfPages
        try {
            onDraw(canvas)
        } finally {
            sheetOnly = false
            sheetPdfPages = emptyMap()
        }
    }

    /** All strokes in one layer of their own, like the tiles: a highlighter covers the paper the same way. */
    private fun drawFreshStrokes(canvas: Canvas, current: InkSession, scale: Float) {
        canvas.saveLayer(null, null)
        canvas.translate(pageLeft, pageTop)
        current.document.strokes.forEach { drawStroke(canvas, it, scale) }
        canvas.restore()
    }

    /** Whether a point of the sheet (page units) lies in [area] of this view, with the sheet as it lies now. */
    fun areaTest(area: RectF): (Double, Double) -> Boolean {
        val box = RectF(area)
        val scale = pixelsPerPageUnit().toDouble()
        val left = pageLeft.toDouble(); val top = pageTop.toDouble()
        val cx = width / 2.0; val cy = height / 2.0
        val radians = Math.toRadians(rotation.toDouble())
        val cosine = kotlin.math.cos(radians); val sine = kotlin.math.sin(radians)
        return { x, y ->
            val dx = left + x * scale - cx
            val dy = top + y * scale - cy
            box.contains((cx + dx * cosine - dy * sine).toFloat(), (cy + dx * sine + dy * cosine).toFloat())
        }
    }

    /** Strokes that lie in an area with at least half of their points. */
    fun strokesWhere(inside: (Double, Double) -> Boolean): List<InkStroke> {
        val sheetWidth = sessionWidth(); val sheetHeight = sessionHeight()
        return session?.document?.strokes.orEmpty().filter { stroke ->
            stroke.points.isNotEmpty() && stroke.points.count { inside(it.x * sheetWidth, it.y * sheetHeight) } * 2 >= stroke.points.size
        }
    }

    /** Typed lines drawn on the sheet and text boxes that lie in an area, from top to bottom. */
    fun typedTextWhere(inside: (Double, Double) -> Boolean): String {
        val scale = pixelsPerPageUnit()
        if (scale <= 0f) return ""
        val found = ArrayList<String>()
        if (showMarkdown && markdown.isNotBlank()) {
            val originX = TEXT_PAD_X + (session?.document?.originX ?: 0.0)
            val originY = TEXT_PAD_Y + (session?.document?.originY ?: 0.0)
            var top = 0f
            for (block in paperBlocks(scale)) when (block) {
                is PaperBlock.Text -> {
                    val layout = block.layout
                    for (line in 0 until layout.lineCount) {
                        val middle = originY + (top + (layout.getLineTop(line) + layout.getLineBottom(line)) / 2f) / scale
                        val from = layout.getLineLeft(line); val to = layout.getLineRight(line)
                        // A line counts when any part of it lies in the area: its ends and points in between are tried.
                        if ((0..12).any { inside(originX + (from + (to - from) * it / 12f) / scale, middle) }) {
                            layout.text.subSequence(layout.getLineStart(line), layout.getLineEnd(line)).toString().trim().let { if (it.isNotEmpty()) found.add(it) }
                        }
                    }
                    top += layout.height
                }
                is PaperBlock.Table -> {
                    var rowTop = top
                    block.rows.forEachIndexed { index, cells ->
                        val height = block.rowHeights.getOrElse(index) { 0f }
                        if ((0..12).any { inside(originX + contentWidthPx / scale * it / 12.0, originY + (rowTop + height / 2f) / scale) }) found.add(cells.joinToString(" | "))
                        rowTop += height
                    }
                    top += 10f * scale + block.rowHeights.sum()
                }
                is PaperBlock.Image -> top += block.frameHeight + 24f * scale
                is PaperBlock.Study -> top += block.height
            }
        }
        for (field in shownNoteTextFields) {
            val (origin, layout) = noteTextBox(field, scale) ?: continue
            val x = (origin.x - pageLeft) / scale; val y = (origin.y - pageTop) / scale
            val centre = inside((x + layout.width / scale / 2f).toDouble(), (y + layout.height / scale / 2f).toDouble())
            if (centre && field.text.isNotBlank()) found.add(field.text.trim())
        }
        return found.joinToString("\n")
    }

    /** A new text box with [text] at a point of this view (below the place an answer is about); null without a sheet or past the limit. */
    fun textFieldAt(x: Float, y: Float, text: String): ch.fasrv.fanotes.desk.NoteTextField? {
        if (session == null || width <= 0) return null
        val (nx, ny) = pageNorm(x, y)
        return ch.fasrv.fanotes.desk.commitArmedTextFieldTap(true, nx, ny, pageFrames, sessionWidth(), sessionHeight(), noteTextFields).placed?.copy(text = text)
    }

    /**
     * Focus ring and drop shadow for the open worksheet field.
     * Drawn on the sheet, under the inline editor, from `.worksheet-textbox textarea:focus`.
     */
    fun updateWorksheetBoxFocus(focused: Boolean) {
        if (worksheetBoxFocused == focused) return
        worksheetBoxFocused = focused
        invalidate()
    }

    fun placeWorksheetBoxChrome(
        fieldLeft: Float,
        fieldTop: Float,
        fieldRight: Float,
        fieldBottom: Float,
        removeLeft: Float,
        removeTop: Float,
        removeRight: Float,
        removeBottom: Float,
        showRemove: Boolean,
    ) {
        val field = worksheetChromeField ?: RectF().also { worksheetChromeField = it }
        field.set(fieldLeft, fieldTop, fieldRight, fieldBottom)
        if (showRemove) {
            val remove = worksheetChromeRemove ?: RectF().also { worksheetChromeRemove = it }
            remove.set(removeLeft, removeTop, removeRight, removeBottom)
        } else {
            worksheetChromeRemove = null
        }
        invalidate()
    }

    fun clearWorksheetBoxChrome() {
        if (worksheetChromeField == null && worksheetChromeRemove == null) return
        worksheetChromeField = null
        worksheetChromeRemove = null
        invalidate()
    }

    private fun drawWorksheetBoxChrome(canvas: Canvas) {
        val field = worksheetChromeField ?: return
        if (field.width() < 1f || field.height() < 1f) return
        val density = resources.displayMetrics.density
        val chrome = ch.fasrv.fanotes.desk.worksheetBoxFieldChrome(worksheetBoxFocused)
        val corner = ch.fasrv.fanotes.desk.BOX_EDITOR_RADIUS_DP * density
        drawSoftShadow(
            canvas,
            fieldShadow,
            field,
            corner,
            chrome.shadowYDp * density,
            chrome.shadowBlurDp * density,
            ch.fasrv.fanotes.desk.worksheetBoxShadowColor(chrome.shadowAlpha),
        )
        val ring = ch.fasrv.fanotes.desk.worksheetFocusRing(
            field.left,
            field.top,
            field.right,
            field.bottom,
            corner,
            chrome.ringDp * density,
        )
        if (ring != null) {
            boxRingPaint.color = ch.fasrv.fanotes.desk.worksheetBoxFocusRingColor(accentColor)
            boxRingPaint.strokeWidth = ring.stroke
            canvas.drawRoundRect(ring.left, ring.top, ring.right, ring.bottom, ring.radius, ring.radius, boxRingPaint)
        }
        val remove = worksheetChromeRemove ?: return
        if (remove.width() < 1f || remove.height() < 1f) return
        drawSoftShadow(
            canvas,
            removeShadow,
            remove,
            remove.width() / 2f,
            ch.fasrv.fanotes.desk.BOX_REMOVE_SHADOW_Y_DP * density,
            ch.fasrv.fanotes.desk.BOX_REMOVE_SHADOW_BLUR_DP * density,
            ch.fasrv.fanotes.desk.worksheetBoxShadowColor(ch.fasrv.fanotes.desk.BOX_REMOVE_SHADOW_ALPHA),
        )
    }

    private fun drawSoftShadow(canvas: Canvas, cache: SoftShadow, rect: RectF, radius: Float, offsetY: Float, blur: Float, color: Int) {
        val bitmap = cache.obtain(rect.width().toInt(), rect.height().toInt(), radius, offsetY, blur, color) ?: return
        canvas.drawBitmap(bitmap, rect.left - cache.pad, rect.top - cache.pad, null)
    }

    private fun drawTiles(canvas: Canvas, current: InkSession, scale: Float) {
        val tile = TILE_PAGE
        // The tiles on screen; a missing one is rasterized here, as before, so ink never pops in late.
        val x0 = floorTo(kotlin.math.floor((-pageLeft) / scale).toInt(), tile)
        val y0 = floorTo(kotlin.math.floor((-pageTop) / scale).toInt(), tile)
        val x1 = floorTo(kotlin.math.floor((width - pageLeft) / scale).toInt(), tile)
        val y1 = floorTo(kotlin.math.floor((height - pageTop) / scale).toInt(), tile)
        var y = y0
        while (y <= y1) {
            var x = x0
            while (x <= x1) {
                val bitmap = tileAt(current, x, y, tile)
                if (bitmap != null) {
                    val left = pageLeft + x * scale
                    val top = pageTop + y * scale
                    val side = tile * scale
                    tileDest.set(left, top, left + side, top + side)
                    canvas.drawBitmap(bitmap, null, tileDest, tilePaint)
                }
                x += tile
            }
            y += tile
        }
        // The ring around them (one tile across, a few rows up and down) is rasterized on a background thread, so
        // scrolling finds the next rows ready instead of drawing every stroke of a new row inside a frame.
        val px0 = x0 - tile
        val px1 = x1 + tile
        val py0 = y0 - tile * TILE_PREFETCH_ROWS
        val py1 = y1 + tile * TILE_PREFETCH_ROWS
        tileWindowTop = py0
        tileWindowBottom = py1
        // Nearest rows first: below the screen, then above, row by row outwards.
        for (step in 1..TILE_PREFETCH_ROWS) {
            for (row in intArrayOf(y1 + step * tile, y0 - step * tile)) {
                var x = px0
                while (x <= px1) {
                    requestTile(current, x, row, tile)
                    x += tile
                }
            }
        }
        var row = y0
        while (row <= y1) {
            requestTile(current, px0, row, tile)
            requestTile(current, px1, row, tile)
            row += tile
        }
        evictDistantTiles(px0, py0, px1, py1, tile)
    }

    /** The rows (page px) the tile cache keeps now; read by [TileRaster]'s thread to skip rows scrolled away. */
    @Volatile private var tileWindowTop = Int.MIN_VALUE
    @Volatile private var tileWindowBottom = Int.MAX_VALUE

    /** Pending background tiles with the [tileEpoch] they were asked in. */
    private val tilePending = HashMap<Long, Int>()

    /** Raised whenever cached tiles are dropped or painted into: a background tile from before is stale. */
    private var tileEpoch = 0

    /**
     * Rasterizes the tile at page px ([x], [y]) on [TileRaster]'s thread unless it is cached or on its way. The strokes
     * that reach it are picked here from the cached boxes; the result is kept only if the document, the raster scale
     * and the tiles are still what they were when it was asked for, otherwise it is dropped and asked again.
     */
    private fun requestTile(current: InkSession, x: Int, y: Int, tile: Int) {
        if (ch.fasrv.fanotes.desk.inkMoveAllocatesFullPage) return
        val key = x.toLong() shl 32 or (y.toLong() and 0xffffffffL)
        if (tiles.containsKey(key) || tilePending[key] == tileEpoch) return
        val document = current.document
        val strokes = document.strokes
        val bounds = tileBounds.table(strokes)
        var count = 0
        for (index in strokes.indices) if (intersectsTile(strokes[index], bounds[index], current, x, y, tile)) count += 1
        if (count == 0) {
            tiles[key] = null
            return
        }
        val reach = IntArray(count)
        var at = 0
        for (index in strokes.indices) if (intersectsTile(strokes[index], bounds[index], current, x, y, tile)) reach[at++] = index
        val epoch = tileEpoch
        val raster = ch.fasrv.fanotes.desk.committedRasterScale(cacheScale)
        val side = ch.fasrv.fanotes.desk.tileBitmapSide(tile, raster)
        val smoothing = strokeSmoothing.toDouble()
        val antiAlias = inkPaint.isAntiAlias
        tilePending[key] = epoch
        TileRaster.submit {
            // A row the scroll already left is not drawn at all (fast flicks queue many rows).
            val wanted = y >= tileWindowTop - tile && y <= tileWindowBottom + tile
            val bitmap = if (!wanted) null
            else TileRaster.rasterize(strokes, reach, x, y, raster, side, document.sourceWidth, document.sourceHeight, smoothing, antiAlias)
            post {
                if (tilePending[key] == epoch) tilePending.remove(key)
                val fresh = epoch == tileEpoch && session?.document === document && !tiles.containsKey(key) &&
                    ch.fasrv.fanotes.desk.committedRasterScale(cacheScale) == raster
                if (!fresh || bitmap == null) {
                    bitmap?.recycle()
                } else {
                    tiles[key] = bitmap
                    invalidate()
                }
            }
        }
    }

    /**
     * Tiles are a fixed page-pixel size, rasterized once at [cacheScale].
     * Pinch-zoom only changes the destination rect, so a Galaxy Tab S6 Lite
     * does not allocate a new bitmap on every frame.
     */
    private fun tileAt(current: InkSession, x: Int, y: Int, tile: Int): Bitmap? {
        val key = x.toLong() shl 32 or (y.toLong() and 0xffffffffL)
        val cached = tiles[key]
        if (cached != null || tiles.containsKey(key)) return cached
        val strokes = current.document.strokes
        val bounds = tileBounds.table(strokes)
        // A tile no stroke reaches stays without a bitmap: no allocation, no texture upload, nothing to draw.
        if (strokes.indices.none { intersectsTile(strokes[it], bounds[it], current, x, y, tile) }) {
            tiles[key] = null
            return null
        }
        val raster = ch.fasrv.fanotes.desk.committedRasterScale(cacheScale)
        val size = ch.fasrv.fanotes.desk.tileBitmapSide(tile, raster)
        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val tileCanvas = Canvas(bitmap)
        tileCanvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
        tileCanvas.translate(-x * raster, -y * raster)
        tileCanvas.scale(raster, raster)
        for (index in strokes.indices) {
            val stroke = strokes[index]
            if (!intersectsTile(stroke, bounds[index], current, x, y, tile)) continue
            drawStroke(tileCanvas, stroke, 1f)
        }
        tiles[key] = bitmap
        return bitmap
    }

    /**
     * Paints a just-committed [stroke] into the tiles that already exist instead of dropping and re-rasterizing
     * them. A tile holds the strokes before it in document order, so painting the new last stroke on top gives
     * the same pixels as a fresh raster, without redrawing every stroke under the pen at each lift.
     * False when that does not hold; the caller then drops the tiles as before.
     */
    private fun paintIntoTiles(current: InkSession, stroke: InkStroke): Boolean {
        if (ch.fasrv.fanotes.desk.inkMoveAllocatesFullPage) return false
        if (current.document.strokes.lastOrNull() !== stroke) return false
        tileEpoch += 1
        val bounds = ch.fasrv.fanotes.desk.strokeSampleBounds(stroke) ?: return false
        val raster = ch.fasrv.fanotes.desk.committedRasterScale(cacheScale)
        val side = ch.fasrv.fanotes.desk.tileBitmapSide(TILE_PAGE, raster)
        val width = current.document.sourceWidth
        val height = current.document.sourceHeight
        val pad = ch.fasrv.fanotes.desk.tileStrokePad(stroke)
        val entries = tiles.entries.iterator()
        while (entries.hasNext()) {
            val entry = entries.next()
            val x = (entry.key shr 32).toInt()
            val y = (entry.key and 0xffffffffL).toInt()
            if (!ch.fasrv.fanotes.desk.boundsNearTile(bounds, width, height, pad, x, y, TILE_PAGE)) continue
            val bitmap = entry.value
            if (bitmap == null || bitmap.isRecycled || bitmap.width != side || bitmap.height != side) {
                // An empty tile (or one from another raster scale) is rebuilt on the next frame.
                bitmap?.recycle()
                entries.remove()
                continue
            }
            val tileCanvas = Canvas(bitmap)
            tileCanvas.translate(-x * raster, -y * raster)
            tileCanvas.scale(raster, raster)
            drawStroke(tileCanvas, stroke, 1f)
        }
        return true
    }

    private var evictedFor = 0L

    /**
     * Drops tiles a tile or more outside the window. Only when the window moved to another tile row or column:
     * walking (and copying) every key on every frame of a scroll was garbage for nothing.
     */
    private fun evictDistantTiles(x0: Int, y0: Int, x1: Int, y1: Int, tile: Int) {
        if (tiles.size <= MAX_TILES) return
        val window = (x0.toLong() * 31 + y0) * 31 * 31 + (x1.toLong() * 31 + y1) + tiles.size.toLong() * 1_000_003L
        if (window == evictedFor) return
        evictedFor = window
        val iterator = tiles.entries.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            val x = (entry.key shr 32).toInt()
            val y = (entry.key and 0xffffffffL).toInt()
            if (x < x0 - tile || x > x1 + tile || y < y0 - tile || y > y1 + tile) {
                entry.value?.recycle()
                iterator.remove()
            }
        }
    }

    /**
     * Repaints the cached tiles under [bounds] (page px: left, top, right, bottom), the box the last erase call changed.
     * It spans the whole swept path of the frame, not only the event point, so ink erased between two frames does not
     * stay painted from a stale tile. Only that box is cleared and redrawn, with just the strokes that can paint into
     * it, so an erase frame no longer re-rasterizes every stroke of the neighbouring tiles on the UI thread. A pixel
     * inside the box is redrawn from every stroke that reaches it, in document order: the same pixels as a fresh tile.
     */
    private fun dropTilesIn(bounds: DoubleArray) {
        tileEpoch += 1
        val current = session
        if (current == null) {
            invalidateTiles()
            return
        }
        val margin = 4.0
        val left = bounds[0] - margin
        val top = bounds[1] - margin
        val right = bounds[2] + margin
        val bottom = bounds[3] + margin
        val strokes = current.document.strokes
        val boxes = tileBounds.table(strokes)
        val raster = ch.fasrv.fanotes.desk.committedRasterScale(cacheScale)
        val side = ch.fasrv.fanotes.desk.tileBitmapSide(TILE_PAGE, raster)
        val pageWidth = current.document.sourceWidth
        val pageHeight = current.document.sourceHeight
        val boxX = kotlin.math.floor(left).toInt()
        val boxY = kotlin.math.floor(top).toInt()
        val boxSide = kotlin.math.ceil(max(right - boxX, bottom - boxY)).toInt().coerceAtLeast(1)
        var reaching: IntArray? = null
        var reachCount = 0
        val iterator = tiles.entries.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            val x = (entry.key shr 32).toInt()
            val y = (entry.key and 0xffffffffL).toInt()
            if (right < x || left > x + TILE_PAGE || bottom < y || top > y + TILE_PAGE) continue
            // A tile no stroke reached stays empty: erasing only removes ink.
            val bitmap = entry.value ?: continue
            if (bitmap.isRecycled || bitmap.width != side || bitmap.height != side) {
                bitmap.recycle()
                iterator.remove()
                continue
            }
            if (reaching == null) {
                reaching = IntArray(strokes.size)
                for (index in strokes.indices) {
                    val box = boxes[index] ?: continue
                    if (ch.fasrv.fanotes.desk.boundsNearTile(box, pageWidth, pageHeight, ch.fasrv.fanotes.desk.tileStrokePad(strokes[index]), boxX, boxY, boxSide)) reaching[reachCount++] = index
                }
            }
            val tileCanvas = Canvas(bitmap)
            tileCanvas.translate(-x * raster, -y * raster)
            tileCanvas.scale(raster, raster)
            tileCanvas.save()
            tileCanvas.clipRect(left.toFloat(), top.toFloat(), right.toFloat(), bottom.toFloat())
            tileCanvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
            for (at in 0 until reachCount) {
                val stroke = strokes[reaching[at]]
                if (!intersectsTile(stroke, boxes[reaching[at]], current, x, y, TILE_PAGE)) continue
                drawStroke(tileCanvas, stroke, 1f)
            }
            tileCanvas.restore()
        }
    }

    private fun settleZoom() {
        val displayed = pixelsPerPageUnit()
        val next = ch.fasrv.fanotes.desk.settledCacheScale(cacheScale, displayed)
        if (cacheScale <= 0f || next > cacheScale + 0.01f || next < cacheScale - 0.01f) {
            cacheScale = next
            invalidateTiles()
        }
    }

    private fun trackNib(event: MotionEvent, index: Int) {
        nibX = if (index in 0 until event.pointerCount) event.getX(index) else event.x
        nibY = if (index in 0 until event.pointerCount) event.getY(index) else event.y
    }

    /**
     * Whether [stroke] may paint into the tile at page px ([x], [y]). One box test against the stroke's cached
     * sample [bounds] instead of a walk over every sample; it also catches a long segment crossing the tile.
     */
    private fun intersectsTile(stroke: InkStroke, bounds: DoubleArray?, current: InkSession, x: Int, y: Int, tile: Int): Boolean {
        if (bounds == null) return false
        return ch.fasrv.fanotes.desk.boundsNearTile(
            bounds,
            current.document.sourceWidth,
            current.document.sourceHeight,
            ch.fasrv.fanotes.desk.tileStrokePad(stroke),
            x,
            y,
            tile,
        )
    }

    private fun drawStroke(canvas: Canvas, stroke: InkStroke, scale: Float) {
        paintCommittedStroke(canvas, inkPaint, stroke, scale, sessionWidth(), sessionHeight(), strokeSmoothing.toDouble(), parseColor(stroke.color))
    }

    /** Screen box of the selection (with the 8 px margin drawSelection paints), or null. */
    private fun selectionScreenBox(): FloatArray? {
        val current = session ?: return null
        if (current.selection.isEmpty()) return null
        var left = Float.POSITIVE_INFINITY
        var top = Float.POSITIVE_INFINITY
        var right = Float.NEGATIVE_INFINITY
        var bottom = Float.NEGATIVE_INFINITY
        for (index in current.selection) {
            val stroke = current.document.strokes.getOrNull(index) ?: continue
            val box = drawnInkBox(stroke, sessionWidth().toDouble(), sessionHeight().toDouble()) ?: continue
            for ((nx, ny) in listOf(box[0] to box[1], box[2] to box[1], box[0] to box[3], box[2] to box[3])) {
                val (sx, sy) = normToScreen(nx, ny)
                left = min(left, sx); right = max(right, sx); top = min(top, sy); bottom = max(bottom, sy)
            }
        }
        return if (left > right) null else floatArrayOf(left - 8f, top - 8f, right + 8f, bottom + 8f)
    }

    /** The round rotate handle above the selection (screen px), shown with the lasso or select tool. */
    private fun rotateHandlePoint(): Pair<Float, Float>? {
        if (inkTool != InkTool.LASSO && inkTool != InkTool.SELECT) return null
        if (lassoing || (selecting && !movingSelection)) return null
        val box = selectionScreenBox() ?: return null
        return (box[0] + box[2]) / 2f to box[1] - 30f * resources.displayMetrics.density
    }

    private fun rotateHandleHit(x: Float, y: Float): Boolean {
        val (hx, hy) = rotateHandlePoint() ?: return false
        return hypot((x - hx).toDouble(), (y - hy).toDouble()) <= 24.0 * resources.displayMetrics.density
    }

    private fun drawRotateHandle(canvas: Canvas) {
        val density = resources.displayMetrics.density
        rotateHandlePaint.color = accentColor
        if (rotatingSelection) {
            // The angle, upright above the pivot while the handle turns the ink.
            val pivot = rotatePivot ?: return
            val (px, py) = normToScreen(pivot.first, pivot.second)
            val text = "${rotateShown.roundToInt()}°"
            rotateTextPaint.textSize = 13f * density
            val half = rotateTextPaint.measureText(text) / 2f + 8f * density
            rotateHandlePaint.style = Paint.Style.FILL
            canvas.drawRoundRect(px - half, py - 12f * density, px + half, py + 10f * density, 7f * density, 7f * density, rotateHandlePaint)
            canvas.drawText(text, px, py + 4f * density, rotateTextPaint)
            return
        }
        val (hx, hy) = rotateHandlePoint() ?: return
        val box = selectionScreenBox() ?: return
        rotateHandlePaint.style = Paint.Style.STROKE
        rotateHandlePaint.strokeWidth = 2f * density
        canvas.drawLine(hx, hy + 8f * density, hx, box[1], rotateHandlePaint)
        rotateHandlePaint.style = Paint.Style.FILL
        canvas.drawCircle(hx, hy, 8f * density, rotateHandlePaint)
    }

    private fun drawSelection(canvas: Canvas, stroke: InkStroke, scale: Float) {
        // The stroke's stored bounds; no walk over its points.
        val box = drawnInkBox(stroke, sessionWidth().toDouble(), sessionHeight().toDouble()) ?: return
        val left = box[0]
        val top = box[1]
        val right = box[2]
        val bottom = box[3]
        val (x1, y1) = normToScreen(left, top)
        val (x2, y2) = normToScreen(right, bottom)
        canvas.drawRect(x1 - 8f, y1 - 8f, x2 + 8f, y2 + 8f, selectPaint)
    }

    private fun drawRuling(canvas: Canvas, style: String, pageWidth: Float, pageHeight: Float, scale: Float) {
        if (style == "blank") return
        ruling.strokeWidth = max(1f, scale * 0.7f)
        fun stepFor(millimeters: Double) = max(2f, (pageWidth * millimeters / 210.0).toFloat())
        fun firstVisible(origin: Float, step: Float): Float {
            if (origin >= -step) return origin
            val jumps = kotlin.math.floor(((-origin) / step).toDouble()).toInt()
            return origin + jumps * step
        }
        when (style) {
            "dots" -> {
                val step = stepFor(7.5)
                ruling.color = Color.parseColor("#5C6B8E")
                ruling.alpha = 70
                val radius = max(0.8f, scale * 1.05f)
                var y = firstVisible(pageTop + step, step)
                val yLimit = min(pageTop + pageHeight, height + step)
                val xLimit = min(pageLeft + pageWidth, width + step)
                while (y < yLimit) {
                    var x = firstVisible(pageLeft + step, step)
                    while (x < xLimit) {
                        canvas.drawCircle(x, y, radius, ruling)
                        x += step
                    }
                    y += step
                }
            }
            "squares", "grid" -> {
                val step = stepFor(if (style == "squares") 5.0 else 7.5)
                ruling.color = Color.parseColor(if (style == "squares") "#5C76A8" else "#677493")
                ruling.alpha = if (style == "squares") 56 else 37
                val start = if (style == "squares") 0f else step
                var x = firstVisible(pageLeft + start, step)
                val xLimit = min(pageLeft + pageWidth, width + step)
                while (x <= xLimit) {
                    canvas.drawLine(x, max(pageTop, 0f), x, min(pageTop + pageHeight, height.toFloat()), ruling)
                    x += step
                }
                var y = firstVisible(pageTop + start, step)
                val yLimit = min(pageTop + pageHeight, height + step)
                while (y <= yLimit) {
                    canvas.drawLine(max(pageLeft, 0f), y, min(pageLeft + pageWidth, width.toFloat()), y, ruling)
                    y += step
                }
            }
            "lines" -> {
                val step = stepFor(7.5)
                ruling.color = Color.parseColor("#677493")
                ruling.alpha = 37
                var y = firstVisible(pageTop + step, step)
                val yLimit = min(pageTop + pageHeight, height + step)
                while (y < yLimit) {
                    canvas.drawLine(max(pageLeft, 0f), y, min(pageLeft + pageWidth, width.toFloat()), y, ruling)
                    y += step
                }
                ruling.color = Color.parseColor("#D25269")
                ruling.alpha = 40
                val margin = pageLeft + step * 1.65f
                canvas.drawLine(margin, pageTop, margin, pageTop + pageHeight, ruling)
            }
            "millimeter" -> {
                val minor = stepFor(1.0)
                val major = stepFor(5.0)
                ruling.color = Color.parseColor("#5C76A8")
                ruling.alpha = 26
                val xLimit = min(pageLeft + pageWidth, width + minor)
                val yLimit = min(pageTop + pageHeight, height + minor)
                var x = firstVisible(pageLeft + minor, minor)
                while (x < xLimit) {
                    canvas.drawLine(x, max(pageTop, 0f), x, min(pageTop + pageHeight, height.toFloat()), ruling)
                    x += minor
                }
                var y = firstVisible(pageTop + minor, minor)
                while (y < yLimit) {
                    canvas.drawLine(max(pageLeft, 0f), y, min(pageLeft + pageWidth, width.toFloat()), y, ruling)
                    y += minor
                }
                ruling.alpha = 56
                x = firstVisible(pageLeft + major, major)
                while (x < xLimit) {
                    canvas.drawLine(x, max(pageTop, 0f), x, min(pageTop + pageHeight, height.toFloat()), ruling)
                    x += major
                }
                y = firstVisible(pageTop + major, major)
                while (y < yLimit) {
                    canvas.drawLine(max(pageLeft, 0f), y, min(pageLeft + pageWidth, width.toFloat()), y, ruling)
                    y += major
                }
            }
        }
    }

    private fun drawBackdrop(canvas: Canvas, scale: Float, placements: List<ch.fasrv.fanotes.desk.WorksheetPlacement>) {
        val store = backdrop.firstOrNull()?.pdf
        if (store == null && pdfStoreShown != null) {
            pdfStoreShown?.release(this)
            pdfStoreShown = null
        }
        if (placements.isEmpty()) {
            if (store != null) {
                drawPdfPages(canvas, scale, store)
                return
            }
            for (slice in backdrop) {
                val top = pageTop + slice.topPagePx * scale
                val destHeight = slice.heightPagePx * scale
                if (top > height || top + destHeight < 0) continue
                val left = pageLeft + slice.leftPagePx * scale
                val destWidth = slice.widthPagePx * scale
                val bitmap = slice.bitmap
                // A page past the rendered ones still has its place (and its ink): a blank sheet stands in for it.
                if (bitmap == null) canvas.drawRect(left, top, left + destWidth, top + destHeight, cardFill)
                else {
                    backdropDest.set(left, top, left + destWidth, top + destHeight)
                    canvas.drawBitmap(bitmap, null, backdropDest, tilePaint)
                }
            }
            return
        }
        cardEdge.strokeWidth = max(1f, scale)
        for (place in placements) {
            val slice = backdrop.firstOrNull { it.worksheetId == place.id && it.page == place.page } ?: continue
            val bitmap = slice.bitmap ?: continue
            val left = pageLeft + place.left.toFloat() * scale
            val top = pageTop + place.top.toFloat() * scale
            val right = left + place.width.toFloat() * scale
            val bottom = top + place.height.toFloat() * scale
            val card = android.graphics.RectF(left, top, right, bottom)
            canvas.drawRect(card, cardFill)
            canvas.drawBitmap(bitmap, null, card, tilePaint)
            canvas.drawRect(card, cardEdge)
            if (place.captionTop >= 0.0 && slice.label.isNotEmpty()) {
                captionPaint.textSize = 13f * scale
                canvas.drawText(slice.label, left, pageTop + (place.captionTop + 18.0).toFloat() * scale, captionPaint)
            }
        }
    }

    private val backdropDest = RectF()
    private var pdfPageTops = DoubleArray(0)
    private var pdfPageHeights = DoubleArray(0)
    private var pdfPagesOf: List<BackdropSlice>? = null
    private var pdfStoreShown: PdfPageStore? = null
    private var pdfFirstPageTraced = false
    private var pdfWantWidth = 0
    private val pdfPagesReady: () -> Unit = { postInvalidateOnAnimation() }

    /**
     * The pages of an on-demand PDF ([PdfPageStore]): only the pages on screen are touched (a binary search over the
     * page boxes, no walk over a 300-page list per frame), each drawn from the sharpest bitmap the store holds, a
     * white sheet until the first one arrives. The store is told which pages are on screen and which come next, and
     * at what width; during a pinch the width stays what it was, so zooming only scales the bitmaps already drawn
     * and the sharp pages are drawn once the fingers lift.
     */
    private fun drawPdfPages(canvas: Canvas, scale: Float, store: PdfPageStore) {
        if (pdfPagesOf !== backdrop) {
            pdfPagesOf = backdrop
            pdfPageTops = DoubleArray(backdrop.size) { backdrop[it].topPagePx.toDouble() }
            pdfPageHeights = DoubleArray(backdrop.size) { backdrop[it].heightPagePx.toDouble() }
        }
        if (pdfStoreShown !== store) {
            pdfStoreShown?.release(this)
            pdfStoreShown = store
            pdfFirstPageTraced = false
        }
        val safeScale = scale.coerceAtLeast(0.0001f)
        // A turned sheet shows a band around the view's centre as tall as the view's diagonal.
        val reach = if (rotation != 0f) hypot(width.toFloat(), height.toFloat()) else height.toFloat()
        val centre = height / 2f
        val bandTop = ((centre - reach / 2f - pageTop) / safeScale).toDouble()
        val bandBottom = ((centre + reach / 2f - pageTop) / safeScale).toDouble()
        val band = bandBottom - bandTop
        val visible = ch.fasrv.fanotes.desk.pdfPagesIn(pdfPageTops, pdfPageHeights, bandTop, bandBottom)
        for (index in visible) {
            val slice = backdrop[index]
            val top = pageTop + slice.topPagePx * scale
            val left = pageLeft + slice.leftPagePx * scale
            backdropDest.set(left, top, left + slice.widthPagePx * scale, top + slice.heightPagePx * scale)
            val bitmap = if (sheetOnly) sheetPdfPages[slice.page] else store.bitmap(slice.page - 1)
            if (bitmap == null) canvas.drawRect(backdropDest, cardFill)
            else {
                // Marks "first PDF page on screen" for the open time in scripts/pdf-perf (an atrace slice; free when
                // tracing is off).
                if (!pdfFirstPageTraced) {
                    pdfFirstPageTraced = true
                    android.os.Trace.beginSection("fanotes:pdf-first-page")
                    android.os.Trace.endSection()
                }
                canvas.drawBitmap(bitmap, null, backdropDest, tilePaint)
            }
        }
        if (sheetOnly) return
        val pinching = fingers.size >= 2
        val shownWidth = (visible.maxOfOrNull { backdrop[it].widthPagePx } ?: backdrop.firstOrNull()?.widthPagePx ?: 0f) * scale
        if (!pinching || pdfWantWidth == 0) pdfWantWidth = ch.fasrv.fanotes.desk.pdfRenderWidth(shownWidth)
        val prefetch = ch.fasrv.fanotes.desk.pdfPagesIn(
            pdfPageTops, pdfPageHeights,
            bandTop - band * ch.fasrv.fanotes.desk.PDF_PREFETCH_SCREENS, bandBottom + band * ch.fasrv.fanotes.desk.PDF_PREFETCH_SCREENS,
        )
        val keep = ch.fasrv.fanotes.desk.pdfPagesIn(
            pdfPageTops, pdfPageHeights,
            bandTop - band * ch.fasrv.fanotes.desk.PDF_KEEP_SCREENS, bandBottom + band * ch.fasrv.fanotes.desk.PDF_KEEP_SCREENS,
        )
        store.want(this, ch.fasrv.fanotes.desk.PdfPageWant(visible, prefetch, keep, pdfWantWidth), pdfPagesReady)
    }

    private fun invalidateTiles(stroke: InkStroke? = null) {
        if (ch.fasrv.fanotes.desk.inkMoveAllocatesFullPage) return
        tileEpoch += 1
        if (stroke == null) {
            tiles.values.forEach { it?.recycle() }
            tiles.clear()
            return
        }
        val current = session
        if (current == null || stroke.pointCount == 0) {
            tiles.values.forEach { it?.recycle() }
            tiles.clear()
            return
        }
        val width = current.document.sourceWidth
        val height = current.document.sourceHeight
        var left = Float.POSITIVE_INFINITY
        var top = Float.POSITIVE_INFINITY
        var right = Float.NEGATIVE_INFINITY
        var bottom = Float.NEGATIVE_INFINITY
        for (index in 0 until stroke.pointCount) {
            val x = (stroke.x(index) * width).toFloat()
            val y = (stroke.y(index) * height).toFloat()
            if (x < left) left = x
            if (y < top) top = y
            if (x > right) right = x
            if (y > bottom) bottom = y
        }
        val pad = (stroke.baseWidth + 48.0).toFloat()
        val rect = ch.fasrv.fanotes.desk.TileRect(left - pad, top - pad, right + pad, bottom + pad)
        val existing = tiles.keys.map { key ->
            ch.fasrv.fanotes.desk.PageTile((key shr 32).toInt(), (key and 0xffffffffL).toInt())
        }
        val drop = ch.fasrv.fanotes.desk.tilesToRebuild(existing, rect, TILE_PAGE)
        for (tile in drop) {
            val key = tile.x.toLong() shl 32 or (tile.y.toLong() and 0xffffffffL)
            tiles.remove(key)?.recycle()
        }
    }

    private var penRingPoint: ch.fasrv.fanotes.desk.PenRing? = null

    private fun trackPenRing(event: MotionEvent) {
        var ring = penRingPoint
        val leaving = event.actionMasked == MotionEvent.ACTION_HOVER_EXIT || event.actionMasked == MotionEvent.ACTION_CANCEL
        if (leaving) {
            penRingPoint = ch.fasrv.fanotes.desk.nextPenRing(
                ring,
                ch.fasrv.fanotes.desk.StylusSample(ch.fasrv.fanotes.desk.StylusPhase.LEAVE, 0f, 0f),
            )
            hoverX = Float.NaN
            hoverY = Float.NaN
            return
        }
        val phase = when (event.actionMasked) {
            MotionEvent.ACTION_HOVER_ENTER, MotionEvent.ACTION_HOVER_MOVE -> ch.fasrv.fanotes.desk.StylusPhase.HOVER
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> ch.fasrv.fanotes.desk.StylusPhase.DOWN
            MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP -> ch.fasrv.fanotes.desk.StylusPhase.UP
            else -> ch.fasrv.fanotes.desk.StylusPhase.MOVE
        }
        for (index in 0 until event.pointerCount) {
            val tool = event.getToolType(index)
            val stylus = tool == MotionEvent.TOOL_TYPE_STYLUS || tool == MotionEvent.TOOL_TYPE_ERASER
            if (!stylus) continue
            val up = event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_POINTER_UP
            val samplePhase = if (up && event.actionIndex == index) ch.fasrv.fanotes.desk.StylusPhase.UP else phase
            ring = ch.fasrv.fanotes.desk.nextPenRing(
                ring,
                ch.fasrv.fanotes.desk.StylusSample(samplePhase, event.getX(index), event.getY(index)),
            )
        }
        penRingPoint = ring
        val drawn = penRingPoint
        if (drawn != null) {
            hoverX = drawn.x
            hoverY = drawn.y
        }
    }

    private fun toolOf(event: MotionEvent, index: Int): PointerTool {
        if (readOnly) return PointerTool.FINGER
        return when (event.getToolType(index)) {
            MotionEvent.TOOL_TYPE_ERASER -> PointerTool.ERASER
            MotionEvent.TOOL_TYPE_STYLUS -> PointerTool.STYLUS
            MotionEvent.TOOL_TYPE_MOUSE -> PointerTool.MOUSE
            MotionEvent.TOOL_TYPE_FINGER -> PointerTool.FINGER
            else -> PointerTool.UNKNOWN
        }
    }

    private fun sample(event: MotionEvent, index: Int, action: PointerAction) = PointerSample(
        pointerId = event.getPointerId(index),
        tool = toolOf(event, index),
        action = action,
        x = event.getX(index),
        y = event.getY(index),
        pressure = event.getPressure(index),
        tiltX = 0f,
        tiltY = 0f,
        timeMs = event.eventTime,
    )

    private fun point(event: MotionEvent, index: Int, x: Double? = null, y: Double? = null, historical: Int = -1, predicted: Boolean = false): StrokePoint {
        val sx = if (historical >= 0) event.getHistoricalX(index, historical) else event.getX(index)
        val sy = if (historical >= 0) event.getHistoricalY(index, historical) else event.getY(index)
        val mapped = if (x != null && y != null) x to y else screenToNorm(sx, sy)
        val pressure = if (historical >= 0) event.getHistoricalPressure(index, historical) else event.getPressure(index)
        val tilt = if (historical >= 0) event.getHistoricalAxisValue(MotionEvent.AXIS_TILT, index, historical) else event.getAxisValue(MotionEvent.AXIS_TILT, index)
        val orientation = if (historical >= 0) event.getHistoricalAxisValue(MotionEvent.AXIS_ORIENTATION, index, historical) else event.getAxisValue(MotionEvent.AXIS_ORIENTATION, index)
        val (tiltX, tiltY) = tiltDegrees(tilt, orientation)
        val time = if (historical >= 0) event.getHistoricalEventTime(historical) else event.eventTime
        return StrokePoint(
            x = mapped.first,
            y = mapped.second,
            t = time.toDouble(),
            pressure = if (pressure > 0f) pressure.toDouble() else if (toolOf(event, index) == PointerTool.MOUSE) 0.55 else 0.35,
            tiltX = tiltX.toDouble(),
            tiltY = tiltY.toDouble(),
            pointerType = if (isPenTool(toolOf(event, index))) "pen" else if (toolOf(event, index) == PointerTool.FINGER) "touch" else "mouse",
        ).also { if (predicted) Unit }
    }

    private fun screenToNorm(x: Float, y: Float) = pageNorm(x, y)

    private fun pageNorm(x: Float, y: Float): Pair<Double, Double> {
        val (ux, uy) = unrotate(x, y)
        val scale = pixelsPerPageUnit().toDouble().coerceAtLeast(0.0001)
        return (ux - pageLeft) / scale / sessionWidth() to (uy - pageTop) / scale / sessionHeight()
    }

    private fun unrotate(x: Float, y: Float): Pair<Float, Float> {
        if (rotation == 0f) return x to y
        val cx = width / 2f
        val cy = height / 2f
        val radians = Math.toRadians(-rotation.toDouble())
        val dx = (x - cx).toDouble()
        val dy = (y - cy).toDouble()
        val cosine = kotlin.math.cos(radians)
        val sine = kotlin.math.sin(radians)
        return (dx * cosine - dy * sine).toFloat() + cx to (dx * sine + dy * cosine).toFloat() + cy
    }

    private fun normToScreen(x: Double, y: Double): Pair<Float, Float> {
        val scale = pixelsPerPageUnit()
        return pageLeft + (x * sessionWidth() * scale).toFloat() to pageTop + (y * sessionHeight() * scale).toFloat()
    }

    fun textColumnPx(): Float = ch.fasrv.fanotes.desk.effectiveContentWidth(
        contentWidthPx.toInt(),
        sessionWidth().toFloat(),
        readableLineLength,
        TEXT_PAD_X,
    )

    private fun clampZoom(value: Float) = value.coerceIn(0.5f, zoomMax.coerceIn(0.5f, 6f))

    private fun pixelsPerPageUnit(): Float {
        val available = (width - padding() * 2).coerceAtLeast(1f)
        return available / unitsAcross().toFloat() * zoom
    }

    private fun linkHit(x: Double, y: Double): ch.fasrv.fanotes.desk.NoteLinkMark? {
        val width = sessionWidth().toDouble()
        val height = sessionHeight().toDouble()
        return linkMarks.firstOrNull { link ->
            val sheet = ch.fasrv.fanotes.desk.noteLinkToSheet(link, pageFrames, width, height)
            kotlin.math.hypot(sheet.first - x, sheet.second - y) < 0.04
        }
    }

    private fun sessionWidth() = session?.document?.sourceWidth ?: PAGE_START_WIDTH
    private fun sessionHeight() = session?.document?.sourceHeight ?: ch.fasrv.fanotes.ink.PAGE_START_HEIGHT
    private fun padding() = 24f * resources.displayMetrics.density

    /** Height (px) of the host's top row drawn over this view; the page starts below it. */
    /** A camera was just restored relative to the page start: the next inset change (the host's row arriving) moves it too. */
    private var insetFollowsCamera = false

    var topInsetPx = 0
        set(value) {
            if (field == value) return
            val old = topStart()
            field = value
            // A page still at its start position follows the row; one the user scrolled stays put.
            pageTop = ch.fasrv.fanotes.desk.pageTopAfterInset(pageTop, old, topStart(), insetFollowsCamera)
            insetFollowsCamera = false
            invalidate()
        }

    // The saved camera is measured from the page start (left padding, row + gap at the top), not from the view's middle:
    // opening a note after a rotation or in another pane (other view size) then keeps its scroll position from the start.
    private fun topStart() = ch.fasrv.fanotes.desk.pageTopStart(topInsetPx, ch.fasrv.fanotes.desk.PAGE_TOP_GAP_DP * resources.displayMetrics.density)
    /**
     * A pan keeps a strip of the page on screen (it could be dragged out of sight, recoverable only by the four-finger reset).
     * Sideways both ways; downwards only (the page's own height can be more than the sheet's when sheets are placed below).
     */
    private fun clampPan() {
        if (rotation != 0f || width <= 0 || height <= 0) return
        val margin = 64f * resources.displayMetrics.density
        pageLeft = ch.fasrv.fanotes.desk.clampPanOffset(pageLeft, width.toFloat(), sessionWidth().toFloat() * pixelsPerPageUnit(), margin)
        pageTop = minOf(pageTop, height - margin)
    }

    /** Finger release velocity (px/s) within the system fling limits, or null when too slow to fling. */
    private fun fingerFlingVelocity(): Pair<Float, Float>? {
        val tracker = velocity ?: return null
        val config = ViewConfiguration.get(context)
        val maximum = config.scaledMaximumFlingVelocity.toFloat()
        tracker.computeCurrentVelocity(1000, maximum)
        val minimum = config.scaledMinimumFlingVelocity.toFloat()
        val vx = ch.fasrv.fanotes.desk.flingVelocity(tracker.xVelocity, minimum, maximum)
        val vy = ch.fasrv.fanotes.desk.flingVelocity(tracker.yVelocity, minimum, maximum)
        return if (vx == 0f && vy == 0f) null else vx to vy
    }

    private fun startFling(vx: Float, vy: Float) {
        if (width <= 0 || height <= 0) return
        stopFling()
        val bounded = rotation == 0f
        val margin = 64f * resources.displayMetrics.density
        val x = if (bounded) ch.fasrv.fanotes.desk.flingRangeX(pageLeft, width.toFloat(), sessionWidth().toFloat() * pixelsPerPageUnit(), margin)
        else ch.fasrv.fanotes.desk.FlingRange(Int.MIN_VALUE / 2, Int.MAX_VALUE / 2)
        val y = if (bounded) ch.fasrv.fanotes.desk.flingRangeY(pageTop, height.toFloat(), margin)
        else ch.fasrv.fanotes.desk.FlingRange(Int.MIN_VALUE / 2, Int.MAX_VALUE / 2)
        val startX = Math.round(pageLeft)
        val startY = Math.round(pageTop)
        flingFracX = pageLeft - startX
        flingFracY = pageTop - startY
        flinger.setFriction(ViewConfiguration.getScrollFriction())
        flinger.fling(startX, startY, vx.toInt(), vy.toInt(), x.min, x.max, y.min, y.max, 0, 0)
        flingLastLeft = pageLeft
        flingLastTop = pageTop
        flingZoom = zoom
        flingGate.start()
        postOnAnimation(flingStep)
    }

    /** Stops a running fling where it is. True when one was running. */
    private fun stopFling(): Boolean {
        removeCallbacks(flingStep)
        if (!flinger.isFinished) flinger.abortAnimation()
        return flingGate.stop()
    }

    private fun stepFling() {
        if (!flingGate.active) return
        // The camera was moved by something else (restore, zoom, reset, inset change): the fling gives way.
        if (pageLeft != flingLastLeft || pageTop != flingLastTop || zoom != flingZoom) {
            stopFling()
            return
        }
        val more = flinger.computeScrollOffset()
        pageLeft = flinger.currX + flingFracX
        pageTop = flinger.currY + flingFracY
        clampPan()
        flingLastLeft = pageLeft
        flingLastTop = pageTop
        invalidate()
        publishCamera()
        if (more) postOnAnimation(flingStep) else stopFling()
    }

    private fun clampTop() {
        pageTop = ch.fasrv.fanotes.desk.clampPageTop(pageTop, topInsetPx, ch.fasrv.fanotes.desk.PAGE_TOP_GAP_DP * resources.displayMetrics.density)
    }
    private fun eraserRadius() = (18.0 + style.baseWidth) * (if (style.brush == "highlighter") 2.2 else 1.0)
    private fun nowIso() = ch.fasrv.fanotes.famd.isoNow()

    private fun fingerSpan(): Float {
        val points = fingers.values.toList()
        if (points.size < 2) return 0f
        return hypot(points[0].first - points[1].first, points[0].second - points[1].second)
    }

    private fun fingerCentroid(): Pair<Float, Float> {
        val points = fingers.values
        return points.sumOf { it.first.toDouble() }.toFloat() / points.size to points.sumOf { it.second.toDouble() }.toFloat() / points.size
    }

    /** A palm took the ink along until the pen came: it goes back to its place and stays selected. */
    private fun takeBackHeldInk(current: InkSession) {
        val held = current.selection
        // Nothing moved (the ink was at the edge), or another version of the page came meanwhile: no step of the drag to undo.
        if (held.isEmpty() || current.document.strokes === heldFrom || !current.canUndo) return
        current.undo()
        current.selectIndices(held)
        onChanged()
    }

    private fun opensOnTap(x: Double, y: Double) =
        linkHit(x, y) != null || worksheetBoxes.any { hitWorksheetBox(it, x, y) } || noteTextFieldHit(x, y) != null

    /** Opens the link, sheet text or text box at a place of the screen, in the order the pen finds them. */
    private fun openAt(screenX: Float, screenY: Float) {
        val (x, y) = screenToNorm(screenX, screenY)
        val link = linkHit(x, y)
        val box = worksheetBoxes.firstOrNull { hitWorksheetBox(it, x, y) }
        when {
            link != null -> {
                selectedLinkId = link.id
                publishLinkChrome()
                requestFocus()
                onOpenLink(link.targetPath)
            }
            box != null -> onEditBox(box.box.id)
            else -> tapNoteTextField(screenX, screenY)
        }
    }

    private fun beginSelectionTurn(current: InkSession, x: Double, y: Double) {
        val pivot = current.selectionCenter() ?: return
        rotatingSelection = true
        rotatePivot = pivot
        rotateStartAngle = current.selectionAngleAt(x, y, pivot)
        rotateShown = 0.0
        heldFrom = current.document.strokes
        current.beginRotate()
    }

    private fun beginSelectionDrag(current: InkSession, x: Double, y: Double) {
        selecting = true
        movingSelection = true
        selectionDragged = false
        heldFrom = current.document.strokes
        current.beginMove()
        anchorX = x
        anchorY = y
    }

    /**
     * Within the box around the whole selection (with a small margin: a single dot has no box to speak of). For a finger
     * the place to take it is at least 48 dp wide and high.
     */
    private fun insideSelection(x: Double, y: Double, finger: Boolean = false): Boolean {
        val current = session ?: return false
        var left = Double.POSITIVE_INFINITY
        var top = Double.POSITIVE_INFINITY
        var right = Double.NEGATIVE_INFINITY
        var bottom = Double.NEGATIVE_INFINITY
        for (index in current.selection) {
            val box = current.document.strokes.getOrNull(index)?.let { drawnInkBox(it, sessionWidth().toDouble(), sessionHeight().toDouble()) } ?: continue
            left = min(left, box[0]); top = min(top, box[1]); right = max(right, box[2]); bottom = max(bottom, box[3])
        }
        if (left > right) return false
        val dp = resources.displayMetrics.density / pixelsPerPageUnit().toDouble().coerceAtLeast(0.0001)
        val unitX = dp / sessionWidth()
        val unitY = dp / sessionHeight()
        val least = if (finger) FINGER_GRAB_DP else 0f
        val marginX = max(SELECTION_GRAB_DP * unitX, (least * unitX - (right - left)) / 2)
        val marginY = max(SELECTION_GRAB_DP * unitY, (least * unitY - (bottom - top)) / 2)
        return x >= left - marginX && x <= right + marginX && y >= top - marginY && y <= bottom + marginY
    }

    private fun hitSelection(x: Double, y: Double): Boolean {
        val current = session ?: return false
        return current.selection.any { index ->
            val stroke = current.document.strokes.getOrNull(index)
            val scale = pixelsPerPageUnit().toDouble()
            stroke != null && ch.fasrv.fanotes.ink.strokeNearPoint(
                stroke, x, y, sessionWidth() * scale, sessionHeight() * scale, 24.0 * resources.displayMetrics.density,
            )
        }
    }

    private fun floorTo(value: Int, tile: Int): Int = Math.floorDiv(value, tile) * tile

    private var frameTopsOf: List<ch.fasrv.fanotes.desk.PageFrame>? = null
    private var frameTops = DoubleArray(0)
    private var frameHeights = DoubleArray(0)
    private var frameHeightsPositive = true

    private fun publishCamera() {
        onCamera(pageLeft, pageTop, pixelsPerPageUnit())
        pdfText.cameraMoved()
        publishSheetActive()
        if (pageFrames.isEmpty()) return
        val scale = pixelsPerPageUnit().toDouble().coerceAtLeast(0.0001)
        val center = (height / 2.0 - pageTop) / scale
        val frames = pageFrames
        if (frameTopsOf !== frames) {
            frameTopsOf = frames
            frameTops = DoubleArray(frames.size) { frames[it].top }
            frameHeights = DoubleArray(frames.size) { frames[it].height }
            frameHeightsPositive = frameHeights.all { it > 0.0 }
        }
        // Every move event of a scroll asks: a binary search, no list of pairs per event.
        val page = if (frameHeightsPositive) ch.fasrv.fanotes.desk.pdfPageAt(center, frameTops, frameHeights)
        else ch.fasrv.fanotes.desk.pdfPageAt(center, frames.map { it.top to it.height })
        if (page != reportedPdfPage) {
            reportedPdfPage = page
            onPdfPage(page)
        }
        val fit = measurePdfFit()
        onPdfZoom(zoom, ch.fasrv.fanotes.desk.pdfZoomModeForZoom(zoom.toDouble(), fit))
    }

    private fun publishSheetActive() {
        val active = ch.fasrv.fanotes.desk.sheetViewAdjusted(
            zoom.toDouble(),
            rotation.toDouble(),
            (pageLeft - restLeft()).toDouble(),
            (pageTop - padding()).toDouble(),
        )
        if (active == reportedSheet) return
        reportedSheet = active
        onSheetActive(active)
    }

    /** Whether the note names a sheet or picture, also one that is not read yet, cannot be read or is folded away. */
    var notesSheet: () -> Boolean = { false }

    /**
     * Beside a sheet or picture the page grows only at the bottom, wherever the pen is: both are laid out from the page's
     * width and corner, so paper at the top or a side moved them, and the text boxes, under the ink for good.
     */
    private fun pageStays() = session?.fixedSheet != true && (notesSheet() || backdropSource.any { it.worksheetId.isNotEmpty() })

    private fun onThePaper(points: List<StrokePoint>) = strokeOnThePaper(points, sessionWidth(), sessionHeight(), pageStays())

    private fun styled(points: List<StrokePoint>) = strokeOf(points, style)

    private fun addGrownSample(current: InkSession, sample: StrokePoint): Boolean {
        val before = current.document
        val accepted = current.addSample(sample) { _, _ -> pageStays() }
        settleGrownPage(before)
        return accepted
    }

    /** Pan by a new left or top pad so the marks already on the page stay put. */
    private fun settleGrownPage(before: InkDocument) {
        val document = session?.document ?: return
        val padX = document.originX - before.originX
        val padY = document.originY - before.originY
        if (padX == 0.0 && padY == 0.0 && document.sourceWidth == before.sourceWidth && document.sourceHeight == before.sourceHeight) return
        val scale = pixelsPerPageUnit()
        if (padX != 0.0) pageLeft -= (ch.fasrv.fanotes.ink.paperOriginScrollDelta(padX) * scale).toFloat()
        if (padY != 0.0) pageTop -= (ch.fasrv.fanotes.ink.paperOriginScrollDelta(padY) * scale).toFloat()
        fun grown(kind: DraftingKind, pose: DraftingPose?) = pose?.let {
            ch.fasrv.fanotes.ink.keepPoseOnGrownPage(kind, it, before.sourceWidth, before.sourceHeight, document.sourceWidth, document.sourceHeight, padX, padY)
        }
        rulerPose = grown(DraftingKind.RULER, rulerPose)
        setSquarePose = grown(DraftingKind.SET_SQUARE, setSquarePose)
        compassPose = grown(DraftingKind.COMPASS, compassPose)
        invalidateTiles()
        onPageGrew(before.sourceWidth, before.sourceHeight, document.sourceWidth, document.sourceHeight, padX, padY)
    }

    private fun drawMarkdown(canvas: Canvas, scale: Float) {
        val blocks = paperBlocks(scale)
        if (blocks.isEmpty()) return
        canvas.save()
        val originX = (session?.document?.originX ?: 0.0).toFloat()
        val originY = (session?.document?.originY ?: 0.0).toFloat()
        canvas.translate(pageLeft + (TEXT_PAD_X + originX) * scale, pageTop + (TEXT_PAD_Y + originY) * scale)
        var number = 1
        for (block in blocks) {
            when (block) {
                is PaperBlock.Text -> {
                    if (showLineNumbers) drawLineNumbers(canvas, block, number, scale)
                    number += block.paragraphStarts.size
                    block.layout.draw(canvas)
                    canvas.translate(0f, block.layout.height.toFloat())
                }
                is PaperBlock.Table -> {
                    if (showLineNumbers) drawNumber(canvas, number.toString(), editorFontPx * scale, scale)
                    number += 1
                    drawTable(canvas, block, scale)
                }
                is PaperBlock.Image -> {
                    if (showLineNumbers) drawNumber(canvas, number.toString(), editorFontPx * scale, scale)
                    number += 1
                    drawImageCard(canvas, block, scale)
                }
                is PaperBlock.Study -> {
                    if (showLineNumbers) drawNumber(canvas, number.toString(), editorFontPx * scale, scale)
                    number += 1
                    canvas.save()
                    canvas.translate(0f, 6f * scale)
                    canvas.scale(block.unit, block.unit)
                    blockPainterFor(accentColor).draw(canvas, block.scene, paperImages)
                    canvas.restore()
                    canvas.translate(0f, block.height)
                }
            }
        }
        canvas.restore()
    }

    private fun paperBlocks(scale: Float): List<PaperBlock> {
        if (scale <= 0f || markdown.isBlank()) return emptyList()
        if (paperBlocks.isNotEmpty() && markdown == cachedMarkdown && imageEpoch == cachedImageEpoch && kotlin.math.abs(scale - textStamp) < scale * 0.03f) return paperBlocks
        val built = blocksOf(markdown, scale)
        paperBlocks = built
        cachedMarkdown = markdown
        cachedImageEpoch = imageEpoch
        textStamp = scale
        return built
    }

    private fun blocksOf(markdown: String, scale: Float): List<PaperBlock> {
        val built = ArrayList<PaperBlock>()
        val textLines = ArrayList<PaperLine>()
        fun flush() {
            if (textLines.isEmpty()) return
            val styled = styledLines(textLines, scale)
            built += PaperBlock.Text(textLayoutFor(styled.text, scale), styled.starts, styled.tasks, styled.links)
            textLines.clear()
        }
        for (line in paperLines(markdown, studyBlocks = true)) {
            if (line.kind == PaperKind.STUDY) {
                flush()
                studyBlock(line.text, scale)?.let { built += it }
            } else if (line.kind == PaperKind.TABLE) {
                flush()
                built += tableBlock(line.text, scale)
            } else if (line.kind == PaperKind.IMAGE) {
                flush()
                val source = paperImageSource(line.text)
                val bitmap = paperImages[source]?.takeIf { !it.isRecycled }
                val frame = if (bitmap == null) 96f * scale else paperImageFrame(bitmap.width, bitmap.height, TEXT_COLUMN * scale).second
                built += PaperBlock.Image(paperImageCaption(line.text), source, frame, bitmap)
            } else {
                textLines += line
            }
        }
        flush()
        return built
    }

    private var blockPainter: LwBlockPainter? = null
    private var blockPainterAccent = 0

    private fun blockPainterFor(accent: Int): LwBlockPainter {
        val current = blockPainter
        if (current != null && blockPainterAccent == accent) return current
        return LwBlockPainter(accent).also {
            blockPainter = it
            blockPainterAccent = accent
        }
    }

    /** Lays a study block out for the text column; the block's text follows the editor font size. */
    private fun studyBlock(text: String, scale: Float): PaperBlock.Study? {
        val parts = text.split('\u001f', limit = 3)
        if (parts.size < 3) return null
        val kind = ch.fasrv.fanotes.study.StudyKind.of(parts[0]) ?: return null
        val fontScale = (editorFontPx / 16f).coerceAtLeast(0.5f)
        val scene = cachedStudyScene(kind.id, parts[2], (TEXT_COLUMN / fontScale).toDouble()) ?: return null
        val unit = scale * fontScale
        return PaperBlock.Study(parts[0], parts[1].toIntOrNull() ?: 0, scene, unit, (scene.height * unit).toFloat() + 12f * scale)
    }

    private fun textLayoutFor(text: CharSequence, scale: Float): StaticLayout {
        val width = (textColumnPx() * scale).toInt().coerceAtLeast(1)
        textPaint.textSize = editorFontPx * scale
        textPaint.typeface = editorTypeface
        return StaticLayout.Builder.obtain(text, 0, text.length, textPaint, width)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setIncludePad(false)
            .setLineSpacing(0f, editorLineHeight)
            .setBreakStrategy(Layout.BREAK_STRATEGY_HIGH_QUALITY)
            .setHyphenationFrequency(Layout.HYPHENATION_FREQUENCY_NONE)
            .build()
    }

    private fun tableBlock(text: String, scale: Float): PaperBlock.Table {
        val rows = tableRows(text)
        val aligns = tableAlignments(text)
        val columns = (rows.maxOfOrNull { it.size } ?: 0).coerceAtLeast(1)
        val colWidth = TEXT_COLUMN * scale / columns
        val inner = (colWidth - 12f * scale).toInt().coerceAtLeast(1)
        val layouts = rows.mapIndexed { rowIndex, row ->
            val face = if (rowIndex == 0) Typeface.BOLD else Typeface.NORMAL
            textPaint.typeface = Typeface.create(editorTypeface, face)
            textPaint.textSize = editorFontPx * scale
            List(columns) { column ->
                val cell = row.getOrElse(column) { "" }
                val align = when (aligns.getOrElse(column) { TableAlign.LEFT }) {
                    TableAlign.CENTER -> Layout.Alignment.ALIGN_CENTER
                    TableAlign.RIGHT -> Layout.Alignment.ALIGN_OPPOSITE
                    TableAlign.LEFT -> Layout.Alignment.ALIGN_NORMAL
                }
                StaticLayout.Builder.obtain(cell, 0, cell.length, textPaint, inner)
                    .setAlignment(align)
                    .setIncludePad(false)
                    .setBreakStrategy(Layout.BREAK_STRATEGY_HIGH_QUALITY)
                    .build()
            }
        }
        textPaint.typeface = editorTypeface
        val heights = FloatArray(rows.size) { row ->
            val content = layouts[row].maxOf { it.height }.toFloat()
            max(content + 10f * scale, 28f * scale)
        }
        return PaperBlock.Table(rows, heights, layouts)
    }

    private fun drawTable(canvas: Canvas, block: PaperBlock.Table, scale: Float) {
        val columns = (block.rows.maxOfOrNull { it.size } ?: 0).coerceAtLeast(1)
        val width = TEXT_COLUMN * scale
        val colWidth = width / columns
        tableLine.strokeWidth = max(1f, scale * 0.6f)
        var y = 0f
        block.rows.forEachIndexed { rowIndex, _ ->
            val height = block.rowHeights[rowIndex]
            if (rowIndex == 0) canvas.drawRect(0f, y, width, y + height, tableHead)
            canvas.drawRect(0f, y, width, y + height, tableLine)
            for (column in 0 until columns) {
                val x = column * colWidth
                if (column > 0) canvas.drawLine(x, y, x, y + height, tableLine)
                val layout = block.cellLayouts[rowIndex][column]
                canvas.save()
                canvas.translate(x + 6f * scale, y + 4f * scale)
                layout.draw(canvas)
                canvas.restore()
            }
            y += height
        }
        canvas.translate(0f, y + 10f * scale)
    }

    private fun drawImageCard(canvas: Canvas, block: PaperBlock.Image, scale: Float) {
        val width = TEXT_COLUMN * scale
        val height = block.frameHeight
        val radius = 12f * scale
        val top = 8f * scale
        val rect = RectF(0f, top, width, top + height)
        cardFill.color = Color.WHITE
        canvas.drawRoundRect(rect, radius, radius, cardFill)
        val bitmap = block.bitmap?.takeIf { !it.isRecycled }
        if (bitmap != null) {
            val pad = 8f * scale
            val dest = RectF(rect.left + pad, rect.top + pad, rect.right - pad, rect.bottom - pad)
            canvas.save()
            canvas.clipPath(android.graphics.Path().apply { addRoundRect(rect, radius, radius, android.graphics.Path.Direction.CW) })
            canvas.drawBitmap(bitmap, null, dest, tilePaint)
            canvas.restore()
        } else {
            textPaint.color = Color.parseColor("#252630")
            textPaint.textSize = 15f * scale
            textPaint.typeface = Typeface.create(editorTypeface, Typeface.BOLD)
            canvas.drawText(block.caption, 16f * scale, rect.centerY() - 4f * scale, textPaint)
            textPaint.typeface = editorTypeface
            textPaint.textSize = 11f * scale
            textPaint.color = Color.parseColor("#5C6B8E")
            val file = block.source.substringAfterLast('/').substringBefore('?')
            if (file.isNotEmpty() && file != block.caption) {
                canvas.drawText(file, 16f * scale, rect.centerY() + 16f * scale, textPaint)
            }
            textPaint.color = Color.parseColor("#252630")
        }
        tableLine.strokeWidth = max(1f, scale)
        canvas.drawRoundRect(rect, radius, radius, tableLine)
        canvas.translate(0f, height + 24f * scale)
    }

    private fun styledLines(lines: List<PaperLine>, scale: Float): StyledPaper {
        val textSize = editorFontPx * scale
        val readable = ch.fasrv.fanotes.desk.paperAccentReadableArgb(accentColor)
        val builder = SpannableStringBuilder()
        val starts = IntArray(lines.size)
        val links = ArrayList<ch.fasrv.fanotes.desk.PaperTextLink>()
        for ((index, line) in lines.withIndex()) {
            val start = builder.length
            starts[index] = start
            val (content, contentLinks) = when (line.kind) {
                PaperKind.BULLET -> {
                    val indent = line.text.takeWhile { it == ' ' || it == '\t' }
                    inline("$indent•  ${line.text.trimStart()}", textSize)
                }
                PaperKind.TASK -> taskLine(line.text, readable, textSize)
                PaperKind.MATH -> line.text to emptyList()
                PaperKind.SPACER -> "" to emptyList()
                PaperKind.RULE -> " " to emptyList()
                else -> inline(line.text, textSize)
            }
            contentLinks.forEach { link ->
                links += link.copy(start = link.start + start, end = link.end + start)
            }
            builder.append(content)
            val end = builder.length
            if (end > start) {
                when (line.kind) {
                    PaperKind.H1 -> builder.setSpan(HeadingSpan(1, textSize), start, end, 0)
                    PaperKind.H2 -> builder.setSpan(HeadingSpan(2, textSize), start, end, 0)
                    PaperKind.H3 -> builder.setSpan(HeadingSpan(3, textSize), start, end, 0)
                    PaperKind.H4 -> builder.setSpan(HeadingSpan(4, textSize), start, end, 0)
                    PaperKind.H5 -> builder.setSpan(HeadingSpan(5, textSize), start, end, 0)
                    PaperKind.H6 -> builder.setSpan(HeadingSpan(6, textSize), start, end, 0)
                    PaperKind.BULLET -> {
                        val indentLen = line.text.takeWhile { it == ' ' || it == '\t' }.length
                        val from = start + indentLen
                        val marker = (from + 2).coerceAtMost(end)
                        if (marker > from) {
                            builder.setSpan(ForegroundColorSpan(readable), from, marker, 0)
                            builder.setSpan(StyleSpan(Typeface.BOLD), from, marker, 0)
                        }
                    }
                    PaperKind.QUOTE -> builder.setSpan(
                        PaperQuoteSpan(readable, textSize),
                        start,
                        end,
                        0,
                    )
                    PaperKind.RULE -> builder.setSpan(PaperThematicRuleSpan(textSize), start, end, 0)
                    PaperKind.CODE -> builder.setSpan(CodeFenceSpan(), start, end, 0)
                    PaperKind.MATH -> builder.setSpan(
                        PaperMathBlockSpan(
                            null,
                            ch.fasrv.fanotes.desk.paperMathFillArgb(accentColor),
                            ch.fasrv.fanotes.desk.paperMathBorderArgb(accentColor),
                            textSize,
                        ),
                        start,
                        end,
                        0,
                    )
                    else -> Unit
                }
            }
            builder.append('\n')
        }
        val sources = IntArray(lines.size) { index ->
            val line = lines[index]
            if (line.kind == PaperKind.TASK) line.sourceLine else -1
        }
        return StyledPaper(builder, starts, sources, links)
    }

    private val numberPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#8A8D98")
        textAlign = Paint.Align.RIGHT
    }

    private fun drawLineNumbers(canvas: Canvas, block: PaperBlock.Text, first: Int, scale: Float) {
        block.paragraphStarts.forEachIndexed { index, offset ->
            val safe = offset.coerceIn(0, block.layout.text.length)
            val visual = block.layout.getLineForOffset(safe)
            drawNumber(canvas, (first + index).toString(), block.layout.getLineBaseline(visual).toFloat(), scale)
        }
    }

    private fun drawNumber(canvas: Canvas, label: String, baseline: Float, scale: Float) {
        numberPaint.textSize = editorFontPx * scale * 0.82f
        numberPaint.typeface = editorTypeface
        canvas.drawText(label, -8f * scale, baseline, numberPaint)
    }

    private fun taskLine(raw: String, readable: Int, textSize: Float): Pair<CharSequence, List<ch.fasrv.fanotes.desk.PaperTextLink>> {
        val done = raw.startsWith("x|")
        val label = raw.substringAfter('|')
        val indent = label.takeWhile { it == ' ' || it == '\t' }
        val rest = label.trimStart()
        val builder = SpannableStringBuilder(indent)
        val boxAt = builder.length
        builder.append(" ")
        builder.setSpan(TaskSpan(done, readable, textSize), boxAt, boxAt + 1, 0)
        val links = if (rest.isEmpty()) {
            emptyList()
        } else {
            val (restText, restLinks) = inline(rest, textSize)
            val shift = builder.length
            builder.append(restText)
            restLinks.map { it.copy(start = it.start + shift, end = it.end + shift) }
        }
        return builder to links
    }

    /**
     * Pen mode draws the note on the sheet. Markers come off the same way as
     * the desktop live preview: bold, italic, strike, code chips, links, and
     * wiki links. A whole-line picture is a separate block, so an image in a
     * sentence keeps its `!` and shows the alt text as a link.
     */
    private fun inline(text: String, textSize: Float): Pair<CharSequence, List<ch.fasrv.fanotes.desk.PaperTextLink>> {
        val (plain, marks) = ch.fasrv.fanotes.desk.detailsPlain(text, collapseImages = false)
        val links = marks.mapNotNull { mark ->
            if (mark.kind != "link" || mark.target.isBlank()) null
            else ch.fasrv.fanotes.desk.PaperTextLink(mark.start, mark.end, mark.target)
        }
        if (marks.isEmpty()) return plain to links
        val builder = SpannableStringBuilder(plain)
        val readable = ch.fasrv.fanotes.desk.paperAccentReadableArgb(accentColor)
        val codeInk = ch.fasrv.fanotes.desk.paperCodeInkArgb(accentColor)
        for (mark in marks) {
            val start = mark.start.coerceIn(0, builder.length)
            val end = mark.end.coerceIn(start, builder.length)
            if (start == end) continue
            val span = when (mark.kind) {
                "strong" -> StrongSpan()
                "emphasis" -> StyleSpan(Typeface.ITALIC)
                "strike" -> StrikeSpan()
                "code" -> PaperCodeSpan(codeInk, textSize)
                "math" -> PaperInlineMathSpan(textSize)
                "link" -> LinkSpan(readable, textSize)
                else -> null
            } ?: continue
            builder.setSpan(span, start, end, 0)
        }
        return builder to links
    }

    private fun smoothOutline(path: Path, outline: FloatArray, scale: Float) {
        val count = outline.size / 2
        if (count < 2) return
        fun coord(index: Int, axis: Int) = outline[(index % count) * 2 + axis] * scale
        path.moveTo(coord(0, 0), coord(0, 1))
        if (count == 2) {
            path.lineTo(coord(1, 0), coord(1, 1))
            path.close()
            return
        }
        for (index in 0 until count) {
            val next = index + 1
            val midX = (coord(index, 0) + coord(next, 0)) / 2f
            val midY = (coord(index, 1) + coord(next, 1)) / 2f
            path.quadTo(coord(index, 0), coord(index, 1), midX, midY)
        }
        path.close()
    }

    private var parsedColorText: String? = null
    private var parsedColor = Color.BLACK

    /** Strokes mostly share a colour; the last parse is reused instead of parsing it per stroke and frame. */
    private fun parseColor(value: String): Int {
        if (value == parsedColorText) return parsedColor
        val color = try {
            Color.parseColor(value)
        } catch (_: IllegalArgumentException) {
            Color.BLACK
        }
        parsedColorText = value
        parsedColor = color
        return color
    }

    private inline fun <T> MotionEvent.use(block: (MotionEvent) -> T): T = try {
        block(this)
    } finally {
        recycle()
    }

    private fun trySnapLive(): Boolean {
        val current = session ?: return false
        if (!shapeCanArm()) return false
        val snapped = snapStrokeToShape(current.livePoints, sessionWidth(), sessionHeight(), shapeSnapSensitivity) ?: return false
        current.replaceLive(snapped.points)
        shapeSnapped = true
        didShapeSnap = true
        onInkNotice(InkNotice("success", shapeRecognizedNotice(snapped.kind)))
        return true
    }

    private fun shapeCanArm(): Boolean {
        if (inkTool != InkTool.PEN) return false
        if (strokeOnGuide || snapLock != null) return false
        if (!inkStrokeAllowsShapeSnap("handwriting", null)) return false
        if (style.brush in NO_SHAPE_SNAP_BRUSHES) return false
        val points = session?.livePoints.orEmpty()
        return points.size >= shapeSnapProfile(shapeSnapSensitivity).minPoints
    }

    private fun armShapeWatch(distancePx: Double) {
        val profile = shapeSnapProfile(shapeSnapSensitivity)
        val wait = shapeWatch.onSample(SystemClock.uptimeMillis(), distancePx, shapeCanArm(), profile)
        scheduleShapeWatch(wait)
    }

    private fun scheduleShapeWatch(waitMs: Long?) {
        shapeHandler.removeCallbacks(shapeDue)
        if (waitMs != null) shapeHandler.postDelayed(shapeDue, waitMs)
    }

    private fun clearShapeWatch() {
        shapeHandler.removeCallbacks(shapeDue)
        shapeWatch.clear()
    }

    private fun onShapeDue() {
        val current = session ?: return
        if (shapeSnapped) return
        val now = SystemClock.uptimeMillis()
        val profile = shapeSnapProfile(shapeSnapSensitivity)
        val looks = strokeLooksLikeShape(current.livePoints, sessionWidth(), sessionHeight(), shapeSnapSensitivity)
        val due = shapeWatch.onDue(now, profile, looks)
        if (due.showHint) onInkNotice(InkNotice("info", FORM_DETECT_NOTICE_TEXT))
        val wait = if (due.trySnap) {
            val snapped = trySnapLive()
            shapeWatch.noteSnap(snapped, SystemClock.uptimeMillis())
        } else {
            due.waitMs
        }
        scheduleShapeWatch(wait)
        if (due.trySnap || due.showHint) invalidate()
    }

    /** The page is about to change under a finger that rubs: nobody knows yet whether it is a palm, so what it took comes back. */
    fun takeBackRubbing() {
        if (inkPointer == MotionEvent.INVALID_POINTER_ID || !erasing || !inkIsFinger) return
        finishInk(true)
        inkPointer = MotionEvent.INVALID_POINTER_ID
    }

    override fun onDetachedFromWindow() {
        // A gesture cannot continue on a detached view: end it (a stroke already drawn is kept, as for ACTION_CANCEL) so a
        // stale pen pointer does not swallow the next stroke, and let go of the tiles and the velocity tracker.
        if (inkPointer != MotionEvent.INVALID_POINTER_ID) {
            finishInk(!inkIsPen)
            inkPointer = MotionEvent.INVALID_POINTER_ID
        }
        // Gesture state of a contact that will never end here: a stale chord or pan id swallows the next contact's moves.
        removeCallbacks(quickMenuDue)
        quickChord.end()
        tabletPanId = MotionEvent.INVALID_POINTER_ID
        eraserHold = 0
        guideDrag = null
        sheetDrag = null
        palm = PalmState()
        fingers.clear()
        stopFling()
        velocity?.recycle()
        velocity = null
        invalidateTiles()
        fieldShadow.clear()
        removeShadow.clear()
        clearShapeWatch()
        studyImages.clear()
        liveLayers.clear()
        textBoxes.clear()
        pdfText.release()
        pdfStoreShown?.release(this)
        pdfStoreShown = null
        super.onDetachedFromWindow()
    }

    private fun penSample(event: MotionEvent, index: Int, historical: Int = -1): StrokePoint {
        val sx = if (historical >= 0) event.getHistoricalX(index, historical) else event.getX(index)
        val sy = if (historical >= 0) event.getHistoricalY(index, historical) else event.getY(index)
        val raw = pageNorm(sx, sy)
        val snapped = snapPen(raw.first, raw.second)
        return point(event, index, snapped.first, snapped.second, historical)
    }

    /** [InkSession.generation] when the pen went down. */
    private var penGeneration = -1L

    /**
     * Adds one pen sample. On the compass a fast pen's samples are far apart, and the straight segment
     * between two of them is a chord inside the circle: the gap is filled along the arc first.
     * Returns the sample and whether the session took it.
     */
    private fun addPenSample(current: InkSession, event: MotionEvent, index: Int, historical: Int = -1): Pair<StrokePoint, Boolean> {
        var sample = penSample(event, index, historical)
        // Another note came under a pen that is still down: the rest of that stroke is not written into it.
        if (current.generation != penGeneration) return sample to false
        val document = current.document
        for (step in compassGap(current.livePoints, sample)) {
            addGrownSample(current, step)
            // The page grew under the arc: the sample is mapped again on the grown page, the rest is not needed.
            if (current.document !== document) {
                sample = penSample(event, index, historical)
                break
            }
        }
        return sample to addGrownSample(current, sample)
    }

    /** Points along the compass circle between the last live point and [sample], when both lie on it. */
    private fun compassGap(live: List<StrokePoint>, sample: StrokePoint): List<StrokePoint> {
        val pose = compassPose ?: return emptyList()
        val lock = snapLock
        if (lock != null && lock.kind != DraftingKind.COMPASS) return emptyList()
        val last = live.lastOrNull() ?: return emptyList()
        val before = live.getOrNull(live.size - 2)
        val display = sheetDisplay()
        val heading = if (before == null) 0 else compassTurnSign(pose, before.x, before.y, last.x, last.y, sessionWidth(), sessionHeight(), display)
        val steps = compassArcFill(pose, last.x, last.y, sample.x, sample.y, sessionWidth(), sessionHeight(), display, heading)
        if (steps.isEmpty()) return emptyList()
        fun lerp(a: Double, b: Double, share: Double) = a + (b - a) * share
        return steps.map { step ->
            sample.copy(
                x = step.x,
                y = step.y,
                t = lerp(last.t, sample.t, step.share),
                pressure = lerp(last.pressure, sample.pressure, step.share),
                tiltX = lerp(last.tiltX, sample.tiltX, step.share),
                tiltY = lerp(last.tiltY, sample.tiltY, step.share),
            )
        }
    }

    private fun snapPen(x: Double, y: Double): Pair<Double, Double> {
        val tools = visibleTools()
        if (tools.isEmpty()) return x to y
        val hit = snapToDraftingTools(x, y, tools, sessionWidth(), sessionHeight(), snapLock, sheetDisplay())
        if (hit != null) strokeOnGuide = true
        return if (hit == null) x to y else hit.x to hit.y
    }

    private fun visibleTools(): List<DraftingToolState> = buildList {
        rulerPose?.let { add(DraftingToolState(DraftingKind.RULER, it)) }
        setSquarePose?.let { add(DraftingToolState(DraftingKind.SET_SQUARE, it)) }
        compassPose?.let { add(DraftingToolState(DraftingKind.COMPASS, it)) }
    }

    private fun poseOf(kind: DraftingKind) = when (kind) {
        DraftingKind.RULER -> rulerPose
        DraftingKind.SET_SQUARE -> setSquarePose
        DraftingKind.COMPASS -> compassPose
    }

    private class SheetDrag(
        val pointerId: Int,
        val id: String,
        val grab: ch.fasrv.fanotes.desk.SheetImageGrab,
        val startX: Double,
        val startY: Double,
        val origin: ch.fasrv.fanotes.desk.SheetImagePlacement,
        val aspect: Double?,
    )

    private fun floatingSheetIds(): Set<String> =
        backdrop.filter { it.worksheetId.isNotEmpty() && it.placement != null }.mapTo(HashSet()) { it.worksheetId }

    /** Page units (the unit of [WorksheetPlacement]) under a screen point. */
    private fun pagePoint(x: Float, y: Float): Pair<Double, Double> {
        val (ux, uy) = unrotate(x, y)
        val scale = pixelsPerPageUnit().toDouble().coerceAtLeast(0.0001)
        return (ux - pageLeft) / scale to (uy - pageTop) / scale
    }

    private fun sheetHandleRadius(): Double = 24.0 * resources.displayMetrics.density / pixelsPerPageUnit().toDouble().coerceAtLeast(0.0001)

    private fun tryBeginSheetDrag(pointerId: Int, event: MotionEvent, index: Int): Boolean {
        val selected = selectedSheetId ?: return false
        val slice = backdrop.firstOrNull { it.worksheetId == selected && it.placement != null } ?: return false
        val origin = slice.placement ?: return false
        val frame = currentPlacements(pixelsPerPageUnit()).firstOrNull { it.id == selected } ?: return false
        val (px, py) = pagePoint(event.getX(index), event.getY(index))
        val grab = ch.fasrv.fanotes.desk.hitSheetImage(frame, px, py, sheetHandleRadius())
        if (grab == ch.fasrv.fanotes.desk.SheetImageGrab.NONE) return false
        val bitmap = slice.bitmap
        val aspect = slice.storedAspect ?: bitmap?.takeIf { !it.isRecycled && it.width > 0 }?.let { it.height.toDouble() / it.width }
        sheetDrag = SheetDrag(pointerId, selected, grab, px, py, origin, aspect)
        navTap = false
        return true
    }

    private fun moveSheetDrag(event: MotionEvent) {
        val drag = sheetDrag ?: return
        val index = event.findPointerIndex(drag.pointerId)
        if (index < 0) return
        val (px, py) = pagePoint(event.getX(index), event.getY(index))
        val next = ch.fasrv.fanotes.desk.draggedSheetPlacement(
            drag.origin, drag.grab, px - drag.startX, py - drag.startY, sessionWidth(), drag.aspect,
        )
        sheetPreview = drag.id to next
        invalidate()
    }

    private fun finishSheetDrag(event: MotionEvent, revoked: Boolean) {
        val drag = sheetDrag ?: return
        sheetDrag = null
        val preview = sheetPreview?.takeIf { it.first == drag.id }?.second
        if (revoked || preview == null || !ch.fasrv.fanotes.desk.sheetPlacementChanged(drag.origin, preview)) {
            sheetPreview = null
        } else {
            // The preview stays until the saved placement arrives with the next backdrop.
            onSheetImageMoved(drag.id, drag.origin, preview)
        }
        invalidate()
    }

    /** A tap selects a placed picture (handles appear) or, on empty paper, clears the selection. */
    private fun trySelectSheetImage(x: Float, y: Float): Boolean {
        val floating = floatingSheetIds()
        if (floating.isEmpty()) return false
        val (px, py) = pagePoint(x, y)
        val hit = ch.fasrv.fanotes.desk.sheetImageAt(currentPlacements(pixelsPerPageUnit()), floating, px, py)
        val next = hit?.id
        if (next == selectedSheetId) return next != null
        selectedSheetId = next
        invalidate()
        return next != null
    }

    private fun drawSheetSelection(canvas: Canvas, scale: Float, placements: List<ch.fasrv.fanotes.desk.WorksheetPlacement>) {
        val id = selectedSheetId ?: return
        val frame = placements.firstOrNull { it.id == id } ?: return
        val density = resources.displayMetrics.density
        val rect = android.graphics.RectF(
            pageLeft + frame.left.toFloat() * scale,
            pageTop + frame.top.toFloat() * scale,
            pageLeft + (frame.left + frame.width).toFloat() * scale,
            pageTop + (frame.top + frame.height).toFloat() * scale,
        )
        sheetSelectPaint.strokeWidth = 2f * density
        canvas.drawRect(rect, sheetSelectPaint)
        canvas.drawCircle(rect.right, rect.bottom, 9f * density, sheetHandlePaint)
    }

    private fun tryBeginGuideDrag(pointerId: Int, event: MotionEvent, index: Int): Boolean {
        val (nx, ny) = pageNorm(event.getX(index), event.getY(index))
        val kind = hitGuide(nx, ny) ?: return false
        val pose = poseOf(kind) ?: return false
        val local = normToLocalMm(nx, ny, pose, sessionWidth(), sessionHeight())
        val mode = when (kind) {
            DraftingKind.RULER -> if (abs(abs(local.x) - rulerLength(pose) / 2) < 14 && abs(local.y) <= rulerWidth(pose) / 2 + 1) "rotate" else "move"
            DraftingKind.SET_SQUARE -> {
                val apexY = setSquareApexSign(pose) * setSquareSize(pose) / 2
                if (hypot(local.x, local.y - apexY) < 14) "rotate" else "move"
            }
            DraftingKind.COMPASS -> {
                val pencil = compassPencilPoint(pose, sessionWidth(), sessionHeight(), sheetDisplay())
                if (radiusMmBetween(pencil.x, pencil.y, nx, ny, sessionWidth(), sessionHeight(), sheetDisplay()) < 12) "radius" else "move"
            }
        }
        val startAngle = angleToPoint(pose.x, pose.y, nx, ny, sessionWidth(), sessionHeight(), sheetDisplay())
        guideDrag = GuideDrag(pointerId, kind, mode, nx, ny, pose, startAngle)
        return true
    }

    /** A second finger anywhere on the sheet: the ruler is too narrow to ask for more. */
    private fun joinGuideTurn(pointerId: Int, event: MotionEvent, index: Int) {
        val drag = guideDrag ?: return
        if (drag.kind != DraftingKind.RULER || drag.second != null) return
        val first = event.findPointerIndex(drag.pointerId)
        if (first < 0) return
        val pose = rulerPose ?: return
        val (ax, ay) = pageNorm(event.getX(first), event.getY(first))
        val (bx, by) = pageNorm(event.getX(index), event.getY(index))
        guideDrag = drag.copy(mode = "turn", grabX = ax, grabY = ay, origin = pose, second = GuideFinger(pointerId, bx, by))
    }

    /** When one of two fingers lifts, the other carries on moving the ruler from where it is now. */
    private fun liftGuideFinger(pointerId: Int, event: MotionEvent) {
        val drag = guideDrag ?: return
        val second = drag.second
        if (second == null) {
            if (drag.pointerId == pointerId) guideDrag = null
            return
        }
        if (pointerId != drag.pointerId && pointerId != second.pointerId) return
        val stays = if (pointerId == drag.pointerId) second.pointerId else drag.pointerId
        val index = event.findPointerIndex(stays)
        val pose = rulerPose
        guideDrag = if (index < 0 || pose == null) {
            null
        } else {
            val (x, y) = pageNorm(event.getX(index), event.getY(index))
            drag.copy(pointerId = stays, mode = "move", grabX = x, grabY = y, origin = pose, second = null)
        }
    }

    private fun hitGuide(x: Double, y: Double): DraftingKind? {
        val sheetWidth = sessionWidth()
        val sheetHeight = sessionHeight()
        compassPose?.let { pose ->
            val centre = radiusMmBetween(pose.x, pose.y, x, y, sheetWidth, sheetHeight, sheetDisplay())
            val pencil = compassPencilPoint(pose, sheetWidth, sheetHeight, sheetDisplay())
            val nearPencil = radiusMmBetween(pencil.x, pencil.y, x, y, sheetWidth, sheetHeight, sheetDisplay()) < 12
            if (centre < 18 || nearPencil) return DraftingKind.COMPASS
        }
        setSquarePose?.let { if (pointInsideSetSquare(x, y, it, sheetWidth, sheetHeight)) return DraftingKind.SET_SQUARE }
        rulerPose?.let { if (pointInsideRuler(x, y, it, sheetWidth, sheetHeight)) return DraftingKind.RULER }
        return null
    }

    private fun moveGuide(event: MotionEvent) {
        val drag = guideDrag ?: return
        val index = event.findPointerIndex(drag.pointerId)
        if (index < 0) return
        val (nx, ny) = pageNorm(event.getX(index), event.getY(index))
        val origin = drag.origin
        val second = drag.second
        val secondIndex = if (second == null) -1 else event.findPointerIndex(second.pointerId)
        if (second != null && secondIndex < 0) return
        val next = when (drag.mode) {
            "turn" -> {
                val (bx, by) = pageNorm(event.getX(secondIndex), event.getY(secondIndex))
                twoFingerTurn(
                    origin,
                    DraftingSample(drag.grabX, drag.grabY),
                    DraftingSample(second!!.grabX, second.grabY),
                    DraftingSample(nx, ny),
                    DraftingSample(bx, by),
                    sessionWidth(),
                    sessionHeight(),
                    1,
                )
            }
            "rotate" -> {
                val angle = angleToPoint(origin.x, origin.y, nx, ny, sessionWidth(), sessionHeight(), sheetDisplay())
                origin.copy(rotation = snapAngle(origin.rotation + shortestAngleDelta(drag.startAngle, angle), 1))
            }
            "radius" -> origin.copy(
                radiusMm = snapRadiusMm(
                    clampCompassRadius(radiusMmBetween(origin.x, origin.y, nx, ny, sessionWidth(), sessionHeight(), sheetDisplay())),
                ),
            )
            else -> origin.copy(x = origin.x + (nx - drag.grabX), y = origin.y + (ny - drag.grabY))
        }
        placeGuide(drag.kind, next)
        invalidate()
    }

    private fun placeGuide(kind: DraftingKind, pose: DraftingPose) {
        var next = keepPoseOnSheet(kind, pose, sessionWidth(), sessionHeight())
        if (kind == DraftingKind.SET_SQUARE) {
            rulerPose?.let { ruler ->
                attachSetSquareToRuler(next, ruler, sessionWidth(), sessionHeight())?.let { next = it }
            }
        }
        when (kind) {
            DraftingKind.RULER -> rulerPose = next
            DraftingKind.SET_SQUARE -> setSquarePose = next
            DraftingKind.COMPASS -> compassPose = next
        }
    }

    private fun drawGuides(canvas: Canvas) {
        val px = pxPerMm()
        if (px <= 0f) return
        rulerPose?.let { drawRuler(canvas, it, px) }
        setSquarePose?.let { drawSetSquare(canvas, it, px) }
        compassPose?.let { drawCompass(canvas, it, px) }
    }

    /** Print colours of the ruler and Geodreieck: dark ink on frosted plastic, drawing edges in the accent. */
    private val guideInk = Color.parseColor("#141B28")
    private val guideInkSoft = Color.parseColor("#4F5A6D")
    private val guideRim = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = Color.argb(77, 24, 32, 46)
    }
    private val guideChipText = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        textAlign = Paint.Align.LEFT
        typeface = Typeface.DEFAULT_BOLD
    }
    private val guidePath = Path()
    private val guideDash by lazy {
        val density = resources.displayMetrics.density
        android.graphics.DashPathEffect(floatArrayOf(4f * density, 3f * density), 0f)
    }
    private val guideBold: Typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    private val guideRegular: Typeface = Typeface.DEFAULT

    private fun guideBody(canvas: Canvas, path: Path) {
        val density = resources.displayMetrics.density
        guideFill.color = Color.parseColor("#F6F8FB")
        guideFill.alpha = 228
        guideFill.setShadowLayer(5f * density, 0f, 1.5f * density, Color.argb(56, 16, 24, 40))
        canvas.drawPath(path, guideFill)
        guideFill.clearShadowLayer()
        guideRim.strokeWidth = density
        canvas.drawPath(path, guideRim)
    }

    private fun guideTickPaint(level: Int, px: Float): Paint = guideTick.apply {
        color = if (level == 0) guideInkSoft else guideInk
        strokeWidth = max(1f, px * if (level == 2) 0.3f else if (level == 1) 0.22f else 0.16f)
    }

    /** Number on the print: bold dark ink, or the accent for 0 and the right angle. */
    private fun guideText(canvas: Canvas, text: String, x: Float, y: Float, size: Float, strong: Boolean = false, soft: Boolean = false, flip: Boolean = false) {
        guideLabel.textSize = size
        guideLabel.color = when {
            strong -> accentColor
            soft -> guideInkSoft
            else -> guideInk
        }
        guideLabel.typeface = if (soft) guideRegular else guideBold
        val baseline = y + size * 0.35f
        if (flip) {
            canvas.save()
            canvas.rotate(180f, x, y)
            canvas.drawText(text, x, baseline, guideLabel)
            canvas.restore()
        } else {
            canvas.drawText(text, x, baseline, guideLabel)
        }
    }

    /** Pill with the tool's angle (accent, bold) and its size, always upright. */
    private fun guideChip(canvas: Canvas, x: Float, y: Float, angle: String, detail: String, flip: Boolean) {
        val density = resources.displayMetrics.density
        guideChipText.textSize = 12f * density
        guideChipText.typeface = guideBold
        val gap = 6f * density
        val angleWidth = guideChipText.measureText(angle)
        guideChipText.typeface = guideRegular
        val detailWidth = guideChipText.measureText(detail)
        val width = angleWidth + gap + detailWidth + 20f * density
        val height = 24f * density
        canvas.save()
        if (flip) canvas.rotate(180f, x, y)
        cardFill.setShadowLayer(3f * density, 0f, density, Color.argb(50, 16, 24, 40))
        canvas.drawRoundRect(x - width / 2, y - height / 2, x + width / 2, y + height / 2, height / 2, height / 2, cardFill)
        cardFill.clearShadowLayer()
        canvas.drawRoundRect(x - width / 2, y - height / 2, x + width / 2, y + height / 2, height / 2, height / 2, guideRim)
        val baseline = y + guideChipText.textSize * 0.36f
        var left = x - width / 2 + 10f * density
        guideChipText.typeface = guideBold
        guideChipText.color = accentColor
        canvas.drawText(angle, left, baseline, guideChipText)
        left += angleWidth + gap
        guideChipText.typeface = guideRegular
        guideChipText.color = guideInkSoft
        canvas.drawText(detail, left, baseline, guideChipText)
        canvas.restore()
    }

    private fun foldedDegrees(rotation: Double): String {
        val degrees = ((Math.toDegrees(rotation) % 360.0) + 360.0) % 360.0
        val folded = if (degrees > 180.0) 360.0 - degrees else degrees
        return "${Math.round(folded)}°"
    }

    private fun guideUpsideDown(rotation: Double): Boolean {
        val turn = ((rotation % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
        return turn > Math.PI / 2 && turn < Math.PI * 1.5
    }

    private fun drawRuler(canvas: Canvas, pose: DraftingPose, px: Float) {
        val density = resources.displayMetrics.density
        val lengthMm = rulerLength(pose)
        val half = (lengthMm / 2.0 * px).toFloat()
        val across = (rulerWidth(pose) / 2.0 * px).toFloat()
        val corner = max(3f * density, 1.2f * px)
        val flip = guideUpsideDown(pose.rotation)
        withPose(canvas, pose) {
            guidePath.reset()
            guidePath.addRoundRect(-half, -across, half, across, corner, corner, Path.Direction.CW)
            guideBody(canvas, guidePath)
            // Tinted strips mark the two edges the pen follows.
            val band = min(1.1f * px, across / 3f)
            guideFill.color = accentColor
            guideFill.alpha = 34
            canvas.drawRect(-half, -across, half, -across + band, guideFill)
            canvas.drawRect(-half, across - band, half, across, guideFill)
            val maxTick = max(1.2f * px, across - px)
            val lengths = floatArrayOf(1.9f * px, 3.1f * px, 4.8f * px).map { min(it, maxTick) }
            val size = max(3.1f * px, min(9f * density, 10f * px * 0.5f))
            val topLabel = -across + lengths[2] + size * 0.75f
            val bottomLabel = across - lengths[2] - size * 0.75f
            val bothLabels = bottomLabel - topLabel >= size
            val minLevel = if (px >= 3.1f) 0 else if (px * 5f >= 3.1f) 1 else 2
            for (tick in scaleTicks(lengthMm)) {
                if (tick.level < minLevel) continue
                val x = ((-lengthMm / 2.0 + tick.mm) * px).toFloat()
                val paint = guideTickPaint(tick.level, px)
                canvas.drawLine(x, -across, x, -across + lengths[tick.level], paint)
                canvas.drawLine(x, across, x, across - lengths[tick.level], paint)
                val label = tick.label ?: continue
                // The first and last number sit inside the body instead of across its rounded ends.
                val lx = min(half - size * 0.45f, max(-half + size * 0.45f, x))
                guideText(canvas, label, lx, topLabel, size, strong = tick.mm == 0.0, flip = flip)
                if (bothLabels) guideText(canvas, label, lx, bottomLabel, size, strong = tick.mm == 0.0, flip = flip)
            }
            guideEdge.color = accentColor
            guideEdge.strokeWidth = max(2f * density, px * 0.45f)
            guideEdge.strokeCap = Paint.Cap.ROUND
            canvas.drawLine(-half + px * 0.6f, -across, half - px * 0.6f, -across, guideEdge)
            canvas.drawLine(-half + px * 0.6f, across, half - px * 0.6f, across, guideEdge)
            if (bothLabels) {
                guideChip(canvas, min(half * 0.42f, max(0f, half - 14f * px - 70f * density)), 0f, foldedDegrees(pose.rotation), "${formatGuideLength(lengthMm)} × ${formatGuideLength(rulerWidth(pose))}", flip)
            }
        }
    }

    private fun formatGuideLength(mm: Double): String {
        val cm = Math.round(mm) / 10.0
        return if (cm % 1.0 == 0.0) "${cm.toInt()} cm" else "${cm.toString().replace('.', ',')} cm"
    }

    private fun drawSetSquare(canvas: Canvas, pose: DraftingPose, px: Float) {
        val density = resources.displayMetrics.density
        val sizeMm = setSquareSize(pose)
        val halfMm = sizeMm / 2.0
        val half = (halfMm * px).toFloat()
        val sign = setSquareApexSign(pose).toFloat()
        val apexY = sign * half
        val flip = guideUpsideDown(pose.rotation)
        withPose(canvas, pose) {
            guidePath.reset()
            guidePath.moveTo(-half, 0f)
            guidePath.lineTo(half, 0f)
            guidePath.lineTo(0f, apexY)
            guidePath.close()
            guideBody(canvas, guidePath)
            // Accent strips inside the three drawing edges.
            val band = 1.1f * px
            val inset = band * 1.4142135f
            guideFill.color = accentColor
            guideFill.alpha = 34
            canvas.drawRect(-half + band, if (sign > 0) 0f else -band, half - band, if (sign > 0) band else 0f, guideFill)
            for (side in intArrayOf(1, -1)) {
                guidePath.reset()
                guidePath.moveTo(side * half, 0f)
                guidePath.lineTo(0f, apexY)
                guidePath.lineTo(0f, apexY - sign * inset)
                guidePath.lineTo(side * (half - inset), 0f)
                guidePath.close()
                canvas.drawPath(guidePath, guideFill)
            }
            // Centre line.
            guideTickPaint(0, px)
            val dash = guideTick.pathEffect
            guideTick.pathEffect = guideDash
            canvas.drawLine(0f, sign * 4.4f * px, 0f, apexY, guideTick)
            guideTick.pathEffect = dash
            // Protractor: outer scale 0° at the right, inner scale 0° at the left.
            val outer = (sizeMm * 0.305 * px).toFloat()
            val inner = (sizeMm * 0.26 * px).toFloat()
            guideEdge.color = guideInk
            guideEdge.strokeWidth = max(1f, px * 0.22f)
            val arc = RectF(-outer, -outer, outer, outer)
            canvas.drawArc(arc, 0f, sign * 180f, false, guideEdge)
            guideEdge.color = guideInkSoft
            arc.set(-inner, -inner, inner, inner)
            canvas.drawArc(arc, 0f, sign * 180f, false, guideEdge)
            val pxPerDegree = outer * Math.PI.toFloat() / 180f
            val degreeStep = if (pxPerDegree >= 2.2f) 1 else if (pxPerDegree * 5f >= 2.2f) 5 else 10
            for (deg in 0..180 step degreeStep) {
                val level = if (deg % 10 == 0) 2 else if (deg % 5 == 0) 1 else 0
                val rad = Math.toRadians(deg.toDouble())
                val cosine = cos(rad).toFloat()
                val sine = sign * sin(rad).toFloat()
                val reach = when (level) {
                    2 -> outer
                    1 -> inner + (outer - inner) * 0.62f
                    else -> inner + (outer - inner) * 0.38f
                }
                val paint = guideTickPaint(level, px)
                if (deg % 90 == 0) {
                    paint.color = accentColor
                    paint.strokeWidth = max(1.6f, px * 0.36f)
                }
                canvas.drawLine(cosine * inner, sine * inner, cosine * reach, sine * reach, paint)
            }
            val degreeSize = max(2.7f * px, min(8.5f * density, pxPerDegree * 10f * 0.42f))
            val outerLabel = outer + max(3.2f * px, degreeSize * 1.05f)
            val innerLabel = inner - max(3.2f * px, degreeSize * 1.05f)
            // 0 and 180 would hang across the base edge; the scale starts at the arc's end.
            for (deg in 10..170 step 10) {
                val rad = Math.toRadians(deg.toDouble())
                val tangent = -sign * (90f - deg)
                val ox = cos(rad).toFloat() * outerLabel
                val oy = sign * sin(rad).toFloat() * outerLabel
                canvas.save()
                canvas.rotate(tangent, ox, oy)
                guideText(canvas, deg.toString(), ox, oy, degreeSize, strong = deg == 90)
                canvas.restore()
                val ix = cos(rad).toFloat() * innerLabel
                val iy = sign * sin(rad).toFloat() * innerLabel
                canvas.save()
                canvas.rotate(tangent, ix, iy)
                guideText(canvas, (180 - deg).toString(), ix, iy, degreeSize * 0.8f, soft = true)
                canvas.restore()
            }
            // Base scale from the centre mark, printed inside the triangle.
            val size = max(2.9f * px, min(9f * density, 10f * px * 0.5f))
            val lengths = floatArrayOf(1.7f * px, 2.9f * px, 4.4f * px)
            val labelY = sign * (lengths[2] + size * 0.9f)
            val labelLimit = halfMm - max(4.5, size / px * 1.4)
            val minLevel = if (px >= 3.1f) 0 else if (px * 5f >= 3.1f) 1 else 2
            for (tick in scaleTicks(halfMm)) {
                if (tick.level < minLevel) continue
                val zero = tick.mm == 0.0
                for (side in if (zero) intArrayOf(1) else intArrayOf(1, -1)) {
                    val x = (side * tick.mm * px).toFloat()
                    val paint = guideTickPaint(tick.level, px)
                    if (zero) {
                        paint.color = accentColor
                        paint.strokeWidth = max(1.6f, px * 0.36f)
                    }
                    // Near the corners the body is lower than a tick: keep the tick inside the 45° legs.
                    val reach = min(if (zero) lengths[2] * 1.25f else lengths[tick.level], max(0f, half - abs(x) - 0.6f * px))
                    canvas.drawLine(x, 0f, x, sign * reach, paint)
                    val label = tick.label ?: continue
                    if (tick.mm <= labelLimit) guideText(canvas, label, x, labelY, size, strong = zero, flip = flip)
                }
            }
            guideEdge.color = accentColor
            guideEdge.strokeWidth = max(2f * density, px * 0.45f)
            guideEdge.strokeCap = Paint.Cap.ROUND
            guideEdge.strokeJoin = Paint.Join.ROUND
            guidePath.reset()
            guidePath.moveTo(-half, 0f)
            guidePath.lineTo(half, 0f)
            guidePath.lineTo(0f, apexY)
            guidePath.close()
            canvas.drawPath(guidePath, guideEdge)
            val chipY = sign * max(outerLabel + degreeSize + 16f * density, min(half * 0.8f, half - 40f * density))
            guideChip(canvas, 0f, chipY, foldedDegrees(pose.rotation), formatGuideLength(sizeMm), flip)
        }
    }

    private fun drawCompass(canvas: Canvas, pose: DraftingPose, px: Float) {
        val radius = clampCompassRadius(pose.radiusMm).toFloat() * px
        val density = resources.displayMetrics.density
        withPose(canvas, pose) {
            guideEdge.color = Color.parseColor("#1B4F82")
            guideEdge.strokeWidth = max(1.5f, px * 0.35f)
            canvas.drawCircle(0f, 0f, radius, guideEdge)
            guideEdge.color = Color.parseColor("#9A3412")
            canvas.drawLine(0f, 0f, radius, 0f, guideEdge)
            guideFill.color = Color.parseColor("#1B4F82")
            guideFill.alpha = 255
            canvas.drawCircle(0f, 0f, 3.5f * density, guideFill)
            guideFill.color = Color.parseColor("#9A3412")
            canvas.drawCircle(radius, 0f, 4.2f * density, guideFill)
        }
    }

    private inline fun withPose(canvas: Canvas, pose: DraftingPose, draw: () -> Unit) {
        val (ox, oy) = normToScreen(pose.x, pose.y)
        canvas.save()
        canvas.translate(ox, oy)
        canvas.rotate(Math.toDegrees(pose.rotation).toFloat())
        draw()
        canvas.restore()
    }

    private fun markdownBottomPagePx(scale: Float): Double {
        if (!showMarkdown || markdown.isBlank() || scale <= 0f) return 0.0
        val originY = session?.document?.originY ?: 0.0
        return TEXT_PAD_Y.toDouble() + originY + (heightOf(paperBlocks(scale), scale) / scale).toDouble()
    }

    private fun heightOf(blocks: List<PaperBlock>, scale: Float): Float {
        var height = 0f
        for (block in blocks) {
            height += when (block) {
                is PaperBlock.Text -> block.layout.height.toFloat()
                is PaperBlock.Table -> block.rowHeights.sum() + 10f * scale
                is PaperBlock.Image -> block.frameHeight + 24f * scale
                is PaperBlock.Study -> block.height
            }
        }
        return height
    }

    /** Page px the paper gives [text] with the current font and column; null before the view has a size. */
    fun textHeightPx(text: String): Double? {
        val scale = pixelsPerPageUnit()
        if (width <= 0 || scale <= 0f) return null
        return if (text.isBlank()) 0.0 else (heightOf(blocksOf(text, scale), scale) / scale).toDouble()
    }

    private fun currentPlacements(scale: Float): List<ch.fasrv.fanotes.desk.WorksheetPlacement> {
        val sheets = backdrop.filter { slice ->
            val bitmap = slice.bitmap
            slice.worksheetId.isNotEmpty() && bitmap != null && !bitmap.isRecycled && bitmap.width > 0 && bitmap.height > 0
        }
        if (sheets.isEmpty()) return emptyList()
        val pages = sheets.map { slice ->
            val bitmap = slice.bitmap!!
            ch.fasrv.fanotes.desk.WorksheetPageSpec(
                slice.worksheetId,
                slice.page,
                slice.storedAspect ?: (bitmap.height.toDouble() / bitmap.width.toDouble()),
                sheetPreview?.takeIf { it.first == slice.worksheetId }?.second ?: slice.placement,
            )
        }
        return ch.fasrv.fanotes.desk.layoutWorksheetPages(sessionWidth(), markdownBottomPagePx(scale), pages)
    }

    /** Where each sheet page starts, in page px (the layout the paper draws). */
    internal fun sheetTops(): List<Double> = currentPlacements(pixelsPerPageUnit()).map { it.top }
    internal fun sheetBoxes(): List<ch.fasrv.fanotes.desk.WorksheetPlacement> = currentPlacements(pixelsPerPageUnit())

    private fun openWorksheetId(): String? = backdrop.firstOrNull { it.worksheetId.isNotEmpty() }?.worksheetId

    private fun pointOnFrame(
        x: Double,
        y: Double,
        frame: ch.fasrv.fanotes.desk.WorksheetPlacement,
        width: Double,
        height: Double,
    ) = ch.fasrv.fanotes.desk.pointOnWorksheet(x, y, frame, width, height)

    private fun hitWorksheetBox(anchored: ch.fasrv.fanotes.desk.AnchoredBox, x: Double, y: Double): Boolean {
        val place = worksheetPlacements.firstOrNull { it.id == anchored.worksheetId && it.page == anchored.box.page.coerceAtLeast(1) } ?: return false
        val width = sessionWidth()
        if (width <= 0.0) return false
        val sheet = ch.fasrv.fanotes.desk.boxOnFrame(anchored.box, place, width, sessionHeight())
        val scale = pixelsPerPageUnit()
        val boxWidth = (anchored.box.width * place.width * scale).toFloat().coerceAtLeast(48f * scale)
        val fontSize = (anchored.box.fontSize * scale).toFloat().coerceAtLeast(12f)
        val card = ch.fasrv.fanotes.desk.worksheetCardHeightPx(anchored.box.text, boxWidth, fontSize, scale)
        val normHeight = if (sessionHeight() > 0.0) card / (sessionHeight() * scale) else 0.04
        val boxSpan = anchored.box.width * place.width / width
        return x >= sheet.first && x <= sheet.first + boxSpan && y >= sheet.second && y <= sheet.second + normHeight
    }

    private fun commitHighlight() {
        val left = min(highlightStartX, highlightEndX)
        val top = min(highlightStartY, highlightEndY)
        val width = abs(highlightEndX - highlightStartX)
        val height = abs(highlightEndY - highlightStartY)
        val placements = currentPlacements(pixelsPerPageUnit())
        worksheetPlacements = placements
        val sheetWidth = sessionWidth()
        val sheetHeight = sessionHeight()
        if (placements.isEmpty()) {
            val frames = pageFrames
            val existing = worksheetHighlights.firstOrNull { anchored ->
                val rect = ch.fasrv.fanotes.desk.highlightToSheet(anchored.mark, frames, sheetWidth, sheetHeight)
                left >= rect.x && left <= rect.x + rect.width && top >= rect.y && top <= rect.y + rect.height && width < 0.02 && height < 0.02
            }
            if (existing != null) {
                onRemoveHighlight(existing.mark.id)
                return
            }
            val mark = ch.fasrv.fanotes.desk.highlightFromDrag(
                left, top, width, height, frames, sheetWidth, sheetHeight,
                "hl-${System.currentTimeMillis().toString(36)}",
            ) ?: return
            val worksheetId = openWorksheetId() ?: return
            onPlaceHighlight(worksheetId, mark)
            return
        }
        val existing = worksheetHighlights.firstOrNull { anchored ->
            val frame = placements.firstOrNull { it.id == anchored.worksheetId && it.page == anchored.mark.page.coerceAtLeast(1) } ?: return@firstOrNull false
            val rect = ch.fasrv.fanotes.desk.highlightFrameToSheet(anchored.mark, frame, sheetWidth, sheetHeight)
            left >= rect.x && left <= rect.x + rect.width && top >= rect.y && top <= rect.y + rect.height && width < 0.02 && height < 0.02
        }
        if (existing != null) {
            onRemoveHighlight(existing.mark.id)
            return
        }
        val id = "hl-${System.currentTimeMillis().toString(36)}"
        for (frame in placements) {
            val mark = ch.fasrv.fanotes.desk.highlightOnFrame(left, top, width, height, frame, sheetWidth, sheetHeight, id) ?: continue
            onPlaceHighlight(frame.id, mark)
            return
        }
    }

    private fun drawHighlights(canvas: Canvas) {
        highlightPaint.style = Paint.Style.FILL
        val sheetWidth = sessionWidth()
        val sheetHeight = sessionHeight()
        worksheetHighlights.forEach { anchored ->
            val rect = if (worksheetPlacements.isEmpty()) {
                ch.fasrv.fanotes.desk.highlightToSheet(anchored.mark, pageFrames, sheetWidth, sheetHeight)
            } else {
                val frame = worksheetPlacements.firstOrNull { it.id == anchored.worksheetId && it.page == anchored.mark.page.coerceAtLeast(1) } ?: return@forEach
                ch.fasrv.fanotes.desk.highlightFrameToSheet(anchored.mark, frame, sheetWidth, sheetHeight)
            }
            val (x1, y1) = normToScreen(rect.x, rect.y)
            val (x2, y2) = normToScreen(rect.x + rect.width, rect.y + rect.height)
            highlightPaint.color = parseColor(anchored.mark.color)
            highlightPaint.alpha = 96
            canvas.drawRect(x1, y1, x2, y2, highlightPaint)
        }
        if (highlighting) {
            val (x1, y1) = normToScreen(min(highlightStartX, highlightEndX), min(highlightStartY, highlightEndY))
            val (x2, y2) = normToScreen(max(highlightStartX, highlightEndX), max(highlightStartY, highlightEndY))
            highlightPaint.color = Color.parseColor("#FFE566")
            highlightPaint.alpha = 70
            canvas.drawRect(x1, y1, x2, y2, highlightPaint)
        }
    }

    private fun sheetDisplay() = DraftingDisplay(
        sessionWidth() * pixelsPerPageUnit().toDouble(),
        sessionHeight() * pixelsPerPageUnit().toDouble(),
    )

    private fun pxPerMm() = pixelsPerPageUnit() * (SOURCE_A4_PX / A4_WIDTH_MM).toFloat()

    private companion object {
        const val TILE_PAGE = 192
        const val SELECTION_DRAG_SLOP_DP = 5f
        /** A finger trembles more than the pen, and needs more room beside a line. */
        const val FINGER_DRAG_SLOP_DP = 8f
        const val FINGER_TAP_TRAVEL_DP = 12f
        const val FINGER_TAP_BESIDE_DP = 14f
        const val PEN_TAP_BESIDE_DP = 8f
        const val FINGER_GRAB_DP = 48f
        /** How far outside its strokes a selection can still be grabbed. Small, so that a wider lasso can start beside it. */
        const val SELECTION_GRAB_DP = 10f
        val NO_SHAPE_SNAP_BRUSHES = setOf("marker", "highlighter", "watercolor", "spray", "paintbrush")
        const val MAX_TILES = 36
        /** Rows of ink tiles rasterized ahead above and below the screen, on [TileRaster]'s thread. */
        const val TILE_PREFETCH_ROWS = 3
        const val TEXT_PAD_X = 72f
        const val TEXT_PAD_Y = 78f
        const val TEXT_COLUMN = 900f - 144f
    }
}

/** Blurred copy of a round rect. The bitmap canvas is software, so the mask filter is real. */
private class SoftShadow {
    var pad: Float = 0f
        private set
    private var bitmap: Bitmap? = null
    private var key: String = ""

    fun obtain(width: Int, height: Int, radius: Float, offsetY: Float, blur: Float, color: Int): Bitmap? {
        if (width < 1 || height < 1 || blur <= 0.5f || width > 1800 || height > 1800) return null
        val token = "$width|$height|$radius|$offsetY|$blur|$color"
        val existing = bitmap
        if (token == key && existing != null && !existing.isRecycled) return existing
        existing?.recycle()
        bitmap = null
        key = ""
        val spread = blur * 2f + kotlin.math.abs(offsetY) + 2f
        pad = spread
        val image = Bitmap.createBitmap(
            (width + spread * 2f).toInt().coerceAtLeast(1),
            (height + spread * 2f).toInt().coerceAtLeast(1),
            Bitmap.Config.ARGB_8888,
        )
        val software = Canvas(image)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        paint.color = color
        paint.maskFilter = BlurMaskFilter(blur, BlurMaskFilter.Blur.NORMAL)
        software.drawRoundRect(
            spread,
            spread + offsetY,
            spread + width,
            spread + offsetY + height,
            radius,
            radius,
            paint,
        )
        bitmap = image
        key = token
        return image
    }

    fun clear() {
        bitmap?.recycle()
        bitmap = null
        key = ""
    }
}

private class StyledPaper(
    val text: CharSequence,
    val starts: IntArray,
    val tasks: IntArray,
    val links: List<ch.fasrv.fanotes.desk.PaperTextLink>,
)

private sealed class PaperBlock {
    class Text(
        val layout: StaticLayout,
        val paragraphStarts: IntArray,
        val taskSources: IntArray,
        val links: List<ch.fasrv.fanotes.desk.PaperTextLink> = emptyList(),
    ) : PaperBlock()
    class Table(val rows: List<List<String>>, val rowHeights: FloatArray, val cellLayouts: List<List<StaticLayout>>) : PaperBlock()
    class Image(val caption: String, val source: String, val frameHeight: Float, val bitmap: android.graphics.Bitmap?) : PaperBlock()
    class Study(val kindId: String, val index: Int, val scene: ch.fasrv.fanotes.study.StudyScene, val unit: Float, val height: Float) : PaperBlock()
}

private data class GuideDrag(
    val pointerId: Int,
    val kind: DraftingKind,
    val mode: String,
    val grabX: Double,
    val grabY: Double,
    val origin: DraftingPose,
    val startAngle: Double,
    /** The second finger while two of them turn the ruler. */
    val second: GuideFinger? = null,
)

private data class GuideFinger(val pointerId: Int, val grabX: Double, val grabY: Double)

private fun strokeOf(points: List<StrokePoint>, style: ch.fasrv.fanotes.ink.StrokeStyle) =
    InkStroke(points, style.baseWidth, style.pressureEnabled, style.color, purpose = style.purpose, brush = style.brush, opacity = style.opacity ?: brushOpacity(style.brush) ?: 1.0, colorEffect = style.colorEffect)

/**
 * The pieces of a stroke that lie on a page of [width] x [height] px that [stays]: each ends or starts exactly on the edge
 * the pen crossed, as on Kanti+ and on a PDF page. Below the page there is paper. A stroke that never left it comes back
 * as it is.
 */
private fun strokeOnThePaper(points: List<StrokePoint>, width: Double, height: Double, stays: Boolean): List<List<StrokePoint>> {
    if (!stays || points.all { it.x in 0.0..1.0 && it.y >= 0.0 }) return listOf(points)
    val clip = ch.fasrv.fanotes.ink.PdfPageStrokeClip(ch.fasrv.fanotes.ink.PdfInkPage(0, 0.0, width, 1e9))
    val pieces = ArrayList<MutableList<StrokePoint>>()
    for (point in points) {
        val step = clip.add(point.x * width, point.y * height)
        val edge = step.edge?.let { (x, y) -> point.copy(x = x / width, y = y / height) }
        if (step.start) pieces += ArrayList<StrokePoint>()
        if (edge != null) pieces.lastOrNull()?.add(edge)
        if (step.append) pieces.last() += point
    }
    return pieces
}

/** Ends the stroke under the pen. Over the edge of a page that [stays] it is cut there; all pieces are one step to undo. */
internal fun InkSession.endStrokeOnThePaper(style: ch.fasrv.fanotes.ink.StrokeStyle, now: String, stays: Boolean): List<InkStroke> {
    val live = livePoints
    val pieces = strokeOnThePaper(live, document.sourceWidth, document.sourceHeight, stays)
    if (pieces.singleOrNull() === live) return listOfNotNull(endStroke(style, now))
    cancelStroke()
    return pieces.map { strokeOf(it, style) }.also { commitHandwriting(it, now) }
}

data class BackdropSlice(
    val topPagePx: Float,
    val heightPagePx: Float,
    val widthPagePx: Float,
    val bitmap: Bitmap?,
    val worksheetId: String = "",
    val label: String = "",
    val page: Int = 1,
    /** Stored floating placement of an image worksheet, null for a full-width block. */
    val placement: ch.fasrv.fanotes.desk.SheetImagePlacement? = null,
    /** Stored aspect (height / width) of a placed image, null when the record has none. */
    val storedAspect: Double? = null,
    /** Where a PDF page starts horizontally on the sheet: the desktop centres its page column. */
    val leftPagePx: Float = 0f,
    /** The open PDF this page is drawn from on demand (page [page] - 1); null for a worksheet or a drawn bitmap. */
    val pdf: PdfPageStore? = null,
)
