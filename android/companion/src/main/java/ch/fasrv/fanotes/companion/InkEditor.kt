package ch.fasrv.fanotes.companion

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.GestureDetector
import android.view.MotionEvent
import android.widget.OverScroller
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.*
import ch.fasrv.fanotes.input.PalmState
import ch.fasrv.fanotes.input.PointerAction
import ch.fasrv.fanotes.input.PointerSample
import ch.fasrv.fanotes.input.PointerTool
import ch.fasrv.fanotes.input.fingerMayNavigate
import ch.fasrv.fanotes.input.tiltDegrees
import ch.fasrv.fanotes.input.touchPalmState
import kotlin.math.hypot

/** The free paper a stroke beside a sheet may run on to below the page: the page grows there. */
private const val PAPER_BELOW = 1e9
/** A free page with a sheet: no pad at the top or the sides, whatever the pen does (see growDocument). */
private val KEEP_THE_SHEET: (Double, Double) -> Boolean = { _, _ -> true }

/** Native phone paper; all stored points use the shared 0–1 contract. */
class CompanionInkView(context: Context, val session: InkSession, private val onChange: () -> Unit) : View(context) {
    var eraser = false
    var panning = false
    var readOnly = false
    var penColor = DEFAULT_PEN_COLOR
    var penWidth = DEFAULT_PEN_WIDTH
    /** The pen draws as the desktop's Textmarker: translucent, flat ends, no pressure (an `art` stroke). */
    var highlighter = false
    /** The text tool: a tap places or opens a text box, a drag moves or resizes one (see [TextBoxOverlay]). */
    var textMode = false
    /** What is drawn under the ink instead of the ruled paper (the pages of a PDF note). */
    var backdrop: InkBackdrop? = null
        set(value) { if (field !== value) field?.release(); field = value; invalidate() }
    /**
     * The page boxes of a PDF note (sheet px). With them a stroke starts only on a page and is clipped to the page it
     * started on: where the pen leaves the page the stroke ends on its border, and it goes on where the pen comes back.
     */
    var pageClip: List<PdfInkPage>? = null
    /**
     * True while a sheet lies on this free page (see [NoteEditorController.hasSheet]): the sheet cannot be moved along
     * with the ink, so the page only grows at its bottom. Asked when the pen goes down.
     */
    var sheetBeneath: () -> Boolean = { false }
    /** The stroke under the pen is written beside a sheet. */
    private var sheetStroke = false
    /** The note's text boxes, drawn over the ink; null on a sheet without them. */
    var textHost: TextBoxHost?
        get() = textBoxes.host
        set(value) { textBoxes.host = value }
    /** Colour of the open text box's outline and grip. */
    var accentColor = TextBoxPainter.ACCENT
        set(value) { field = value; sectionPainter.accent = value }
    /** The editor's side of the section chrome; null (a PDF page, a read-only note) means no section UI at all. */
    var sectionHost: SectionHost? = null
        set(value) { if (field !== value) { field = value; sectionGesture = null; invalidate() } }
    /** Armed by the toolbar: the next tap on the sheet places a section (or subsection). */
    var sectionPlacing: SectionPlacing? = null
        set(value) { if (field != value) { field = value; sectionGesture = null; lastPlaceY = -1f; invalidate() } }
    /** Picking sections to merge; [sectionPicks] are the ones chosen so far. */
    var sectionMergePicking = false
        set(value) { if (field != value) { field = value; invalidate() } }
    var sectionPicks: List<String> = emptyList()
        set(value) { if (field != value) { field = value; invalidate() } }
    private val sectionPainter = SectionPainter()
    private var sectionGesture: SectionGesture? = null
    /** A finger that began on section chrome or a placing tap and then moved: it pans the sheet until it lifts. */
    private var sectionPan = false
    /** Called right after the pen finished a stroke (not for an erase or a cancel), with that stroke. */
    var onPenStroke: ((InkStroke) -> Unit)? = null
    /** True while the pen or the eraser is on the sheet. */
    var onPenDown: ((Boolean) -> Unit)? = null
    private var syncedDocument: InkDocument? = null
    // The geometry of the visible bands, recomputed only when one of these changes.
    private var geoBands: List<SectionBand>? = null
    private var geoZoom = 0f
    private var geoX = 0f
    private var geoY = 0f
    private var geoW = 0
    private var geoH = 0
    private var geoMerge = false
    private var geoView: SectionView? = null
    private var geoList: List<SectionChrome> = emptyList()
    private var lastPlaceY = -1f
    private var bandsFor: InkDocument? = null
    private var bandsCache: List<SectionBand> = emptyList()
    internal val textBoxes = TextBoxOverlay { t(R.string.text_box_placeholder) }.also { it.density = context.resources.displayMetrics.density }
    private var clip: PdfPageStrokeClip? = null
    /** A pen gesture that started beside every page draws nothing. */
    private var clipBlocked = false
    /** A piece of the clipped stroke is under the pen (begun and not yet ended). */
    private var pieceOpen = false
    private var liveHighlighter = false
    /** The zoom before the stroke under the pen made the page grow; null while it has not. */
    private var zoomBeforeGrow: Float? = null
    private var textGesture: TextGesture? = null
    private var pendingFocus: FloatArray? = null
    private var camera = InkCamera()
    /** The sheet y (px) at the top of the view; tests read it to see whether a touch panned. */
    internal val pageTop: Float get() = camera.pageY
    /** The camera shown (tests). */
    internal val shownCamera: InkCamera get() = camera
    private val fingers = LinkedHashMap<Int, Pair<Float, Float>>()
    private var pinchCamera = InkCamera()
    private var pinchSpan = 1f
    private var pinchCx = 0f
    private var pinchCy = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var palm = PalmState()
    private var sawStylus = false
    private var drawing = false
    private var erasing = false
    private var navigating = false
    private var penPointer = -1
    /** Committed ink in background-rendered tiles; this view only blits them. */
    internal val tiles = InkTileCache(onTileReady = { invalidate() })
    private val painter = InkStrokePainter()
    private val live = LiveStrokeBuffer()
    private val scroller = OverScroller(context)
    private var velocity: VelocityTracker? = null
    private val paperPaint = Paint().apply { color = 0xFFFCFBF7.toInt() }
    private val rulingPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFD8DDD9.toInt(); strokeWidth = 1f }
    private val detector = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(e: MotionEvent): Boolean = true
        override fun onDoubleTap(e: MotionEvent): Boolean {
            if (!readOnly && !panning) return false
            abortFling()
            camera = doubleTapZoom(camera, e.x, e.y, width.toFloat(), height.toFloat(), session.document.sourceWidth, session.document.sourceHeight)
            invalidate()
            return true
        }
    })
    /** A pan or pinch is over: the next frame snaps to the pixel grid and renders the tiles of the new scale. */
    private val settleCache = Runnable {
        if (!navigating && fingers.size < 2) invalidate()
    }

    init {
        isFocusable = true
        isClickable = true
        contentDescription = t(R.string.handwriting_page_use_the_pen_to_draw_or_two_fing)
    }

    fun bindDocument(document: InkDocument) {
        if (session.document === document) return
        if (session.document.strokes === document.strokes &&
            session.document.sourceWidth == document.sourceWidth &&
            session.document.sourceHeight == document.sourceHeight &&
            session.document.updatedAt == document.updatedAt
        ) return
        session.replace(document)
        // Another document: none of the old tiles may show, not even as a fallback.
        tiles.release()
        camera = clampInkCamera(camera, width.toFloat().coerceAtLeast(1f), height.toFloat().coerceAtLeast(1f), document.sourceWidth, document.sourceHeight)
        invalidate()
    }

    fun syncFromSession() {
        if (drawing || erasing) return
        val doc = session.document
        // Another document object (a title, edges or a fold from a menu) repaints even when the strokes are the same.
        if (doc !== syncedDocument) { syncedDocument = doc; invalidate() }
        else if (doc.strokes !== tiles.strokes) invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        camera = clampInkCamera(camera, w.toFloat().coerceAtLeast(1f), h.toFloat().coerceAtLeast(1f), session.document.sourceWidth, session.document.sourceHeight)
        pendingFocus?.let { focusSheet(it[0], it[1], it[2]) }
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat().coerceAtLeast(1f)
        val h = height.toFloat().coerceAtLeast(1f)
        val doc = session.document
        val scale = displayedScale(w, doc.sourceWidth, camera.zoom)
        val pinching = fingers.size >= 2
        if (!navigating && !pinching && scroller.isFinished) snapToPixels(scale)
        val sheetRight = camera.pageX + w / scale.coerceAtLeast(1e-6f)
        val sheetBottom = camera.pageY + h / scale.coerceAtLeast(1e-6f)
        val sectionsOn = sectionsActive()
        // A sheet with sections that is not edited here (read only, a preview) still shows them, like the reader does.
        val staticSections = !sectionsOn && backdrop == null && doc.extras["sections"] != null
        val bands = if (sectionsOn) shownBands() else if (staticSections) bands() else emptyList()
        val sectionView = if (sectionsOn) geometryFor(bands, scale) else null
        val geos = if (sectionsOn) geoList else emptyList()
        canvas.save()
        canvas.translate(-camera.pageX * scale, -camera.pageY * scale)
        canvas.scale(scale, scale)
        val under = backdrop
        if (under != null) {
            under.draw(canvas, scale, camera.pageX, camera.pageY, sheetRight, sheetBottom, settled = !navigating && !pinching && scroller.isFinished)
        } else {
            canvas.drawRect(camera.pageX, camera.pageY, sheetRight, sheetBottom, paperPaint)
            drawRuling(canvas, doc, scale)
        }
        // Section bands lie under the ink.
        if (sectionsOn || staticSections) sectionPainter.drawBands(canvas, bands, doc.sourceWidth, scale, camera.pageY, sheetBottom, if (sectionsOn) mergeShow() else null)
        canvas.restore()
        // The strokes and the page size always come from the same document, so a grow mid-stroke never misplaces ink.
        tiles.setContent(doc.strokes, doc.sourceWidth, doc.sourceHeight, doc.originX, doc.originY, session.lastDelta)
        tiles.draw(canvas, scale, camera.pageX, camera.pageY, width.coerceAtLeast(1), height.coerceAtLeast(1), settled = !pinching)
        val pending = tiles.pendingStrokes
        val showLive = drawing && !erasing && (clip == null || pieceOpen)
        val boxes = textHost?.textFields?.isNotEmpty() == true
        if (pending.isEmpty() && !showLive && !boxes && !sectionsOn && !staticSections) return
        canvas.save()
        canvas.translate(-camera.pageX * scale, -camera.pageY * scale)
        canvas.scale(scale, scale)
        // Strokes just committed whose tiles are still being drawn; then the stroke under the pen.
        for (stroke in pending) painter.draw(canvas, stroke, doc.sourceWidth, doc.sourceHeight)
        if (showLive) {
            live.sync(session.livePoints, doc.sourceWidth, doc.sourceHeight, penWidth, penPointer >= 0 && !liveHighlighter)
            painter.drawLive(canvas, live, penColor, penWidth, liveHighlighter)
        }
        // Text boxes lie over the ink, as on the desktop.
        if (boxes) textBoxes.draw(canvas, scale, camera.pageX, camera.pageY, sheetRight, sheetBottom, accentColor)
        if (sectionView != null) sectionPainter.drawTitles(canvas, geos, sectionView)
        else if (staticSections) sectionPainter.drawReader(canvas, bands, doc.sourceWidth, scale, camera.pageY, sheetBottom, over = true)
        canvas.restore()
        if (sectionView != null) drawSectionChrome(canvas, geos, sectionView)
    }

    // ---- sections ----------------------------------------------------------------------------------------------------

    private fun sectionsActive(): Boolean {
        val host = sectionHost ?: return false
        return !readOnly && host.sectionsEnabled
    }

    private fun sectionViewOrNull(scale: Float): SectionView? {
        if (!sectionsActive()) return null
        val doc = session.document
        return SectionView(scale, camera.pageX, camera.pageY, resources.displayMetrics.density, doc.sourceWidth, doc.sourceHeight, width.toFloat().coerceAtLeast(1f), height.toFloat().coerceAtLeast(1f))
    }

    /** The view and the chrome of the visible [bands]: kept while the bands, camera, size and merge mode are the same. */
    private fun geometryFor(bands: List<SectionBand>, scale: Float): SectionView? {
        val cached = geoView
        if (cached != null && geoBands === bands && geoZoom == camera.zoom && geoX == camera.pageX && geoY == camera.pageY &&
            geoW == width && geoH == height && geoMerge == sectionMergePicking) return cached
        val view = sectionViewOrNull(scale) ?: return null
        geoView = view; geoBands = bands; geoZoom = camera.zoom; geoX = camera.pageX; geoY = camera.pageY; geoW = width; geoH = height; geoMerge = sectionMergePicking
        geoList = visibleSectionGeometries(bands, view, sectionMergePicking)
        return view
    }

    /** The bands of the shown document, read again only when the document is another object. */
    private fun bands(): List<SectionBand> {
        val doc = session.document
        if (bandsFor !== doc) { bandsCache = sectionBands(doc); bandsFor = doc }
        return bandsCache
    }

    private var mergeFor: InkDocument? = null
    private var mergePicksFor: List<String> = emptyList()
    private var mergeCache: SectionMergeShow? = null

    /** The merge being picked, as core would do it now: the band that stays and the ones that go. Null when not picking. */
    private fun mergeShow(): SectionMergeShow? {
        if (!sectionMergePicking) return null
        val doc = session.document
        if (mergeFor !== doc || mergePicksFor != sectionPicks) {
            val plan = if (sectionPicks.size >= 2) planSectionMerge(doc, sectionPicks) else null
            mergeCache = SectionMergeShow(sectionPicks, plan?.keeperId, plan?.removeIds?.toSet().orEmpty())
            mergeFor = doc; mergePicksFor = sectionPicks
        }
        return mergeCache
    }

    /** The bands as drawn: the one whose edge is being dragged shows its new width. */
    private fun shownBands(): List<SectionBand> {
        val all = bands()
        val gesture = sectionGesture ?: return all
        val id = gesture.hit?.id ?: return all
        if (!gesture.moved || (gesture.hit !is SectionChromeHit.LeftEdge && gesture.hit !is SectionChromeHit.RightEdge)) return all
        return all.map { if (it.id == id) it.copy(left = gesture.left, right = gesture.right) else it }
    }

    private fun drawSectionChrome(canvas: Canvas, geos: List<SectionChrome>, view: SectionView) {
        sectionPainter.drawChrome(canvas, geos, view, mergeShow())
        val d = view.density
        val gesture = sectionGesture
        if (sectionPlacing != null) {
            // Only the pen shows the guide: a finger taps (or pans), it does not aim.
            val y = if (gesture != null && !gesture.finger) gesture.y else lastPlaceY
            if (y >= 0f) sectionPainter.drawGuide(canvas, y, sectionPainter.label(if (sectionPlacing == SectionPlacing.SUB) R.string.subsection_guide else R.string.section_guide), view.viewWidth, d)
        } else if (gesture != null && gesture.moved) {
            val guide = gesture.guideY ?: return
            when (gesture.hit) {
                is SectionChromeHit.HeightBar -> sectionPainter.drawGuide(canvas, view.screenY(guide * view.sheetHeight), sectionPainter.label(R.string.section_height_guide), view.viewWidth, d)
                is SectionChromeHit.Grip -> sectionPainter.drawGuide(canvas, view.screenY(guide * view.sheetHeight), sectionPainter.label(R.string.section_position_guide), view.viewWidth, d)
                else -> Unit
            }
        }
    }

    /** One touch that began on section chrome (or a placing tap): it owns its pointer until it ends. */
    private class SectionGesture(val hit: SectionChromeHit?, val nested: Boolean, val downX: Float, val downY: Float, val finger: Boolean, val navFinger: Boolean, val pointerId: Int, val downTime: Long) {
        var moved = false
        var x = downX
        var y = downY
        var left = 0.0
        var right = 1.0
        /** Where a height or reorder drop would land, 0-1 of the sheet height (from the host); null: no guide. */
        var guideY: Double? = null
    }

    private fun cancelSection() {
        if (sectionGesture == null) return
        sectionGesture = null
        invalidate()
    }

    /** The drags that move something: a finger that only navigates must hold on them before it drags. */
    private fun isDragHit(hit: SectionChromeHit?) =
        hit is SectionChromeHit.HeightBar || hit is SectionChromeHit.Grip || hit is SectionChromeHit.LeftEdge || hit is SectionChromeHit.RightEdge

    /** The gesture turns into a pan from where it began, and the sheet follows the finger until it lifts. */
    private fun startSectionPan(gesture: SectionGesture, event: MotionEvent) {
        sectionGesture = null
        lastPlaceY = -1f
        sectionPan = true
        val down = MotionEvent.obtain(gesture.downTime, gesture.downTime, MotionEvent.ACTION_DOWN, gesture.downX, gesture.downY, 0)
        try { handleNav(down) } finally { down.recycle() }
        handleNav(event)
        invalidate()
    }

    /** True when the event belongs to a section gesture (placing tap or chrome); the caller then returns. */
    private fun handleSection(event: MotionEvent, stylus: Boolean): Boolean {
        val host = sectionHost
        if (host == null || readOnly || !host.sectionsEnabled) { sectionGesture = null; return false }
        val gesture = sectionGesture
        // A finger's gesture ends when a second pointer lands; a pen's goes on (a resting palm is not a second hand).
        if (gesture != null && gesture.finger && event.pointerCount >= 2) { cancelSection(); return false }
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                sectionGesture = null
                if (event.pointerCount != 1) return false
                val buttons = event.buttonState and (MotionEvent.BUTTON_STYLUS_PRIMARY or MotionEvent.BUTTON_STYLUS_SECONDARY)
                if (event.getToolType(0) == MotionEvent.TOOL_TYPE_ERASER || (stylus && buttons != 0)) return false
                val finger = !stylus && event.getToolType(0) != MotionEvent.TOOL_TYPE_STYLUS
                val navFinger = finger && (sawStylus || panning)
                val scale = displayedScale(width.toFloat(), session.document.sourceWidth, camera.zoom)
                val placing = sectionPlacing
                if (placing != null) {
                    sectionGesture = SectionGesture(null, placing == SectionPlacing.SUB, event.x, event.y, finger, navFinger, event.getPointerId(0), event.eventTime)
                    if (!finger) lastPlaceY = event.y
                } else {
                    val view = sectionViewOrNull(scale) ?: return false
                    val hit = hitSection(bands(), event.x, event.y, view, sectionMergePicking) ?: return false
                    // The pen writes a title; a finger edits it only when it does not draw itself.
                    if (hit is SectionChromeHit.Title && !(finger && (sawStylus || panning || textMode))) return false
                    val band = bands().firstOrNull { it.id == hit.id }
                    sectionGesture = SectionGesture(hit, false, event.x, event.y, finger, navFinger, event.getPointerId(0), event.eventTime).also {
                        it.left = band?.left ?: 0.0
                        it.right = band?.right ?: 1.0
                    }
                }
                abortFling()
                invalidate()
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                gesture ?: return false
                val index = event.findPointerIndex(gesture.pointerId)
                if (index < 0) return true
                gesture.x = event.getX(index)
                gesture.y = event.getY(index)
                if (!gesture.moved && hypot(gesture.x - gesture.downX, gesture.y - gesture.downY) > ViewConfiguration.get(context).scaledTouchSlop) {
                    // A finger scrolls while placing; one that only navigates scrolls from chrome unless it held first.
                    val held = event.eventTime - gesture.downTime >= SECTION_HOLD_MS
                    if (gesture.finger && (gesture.hit == null || (gesture.navFinger && !(isDragHit(gesture.hit) && held)))) {
                        startSectionPan(gesture, event)
                        return true
                    }
                    gesture.moved = true
                }
                if (gesture.moved) updateSectionDrag(gesture)
                if (gesture.hit == null && !gesture.finger) lastPlaceY = gesture.y
                invalidate()
                return true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP -> {
                gesture ?: return false
                // Another pointer lifting (a palm beside the pen) does not end the gesture.
                if (event.getPointerId(event.actionIndex) != gesture.pointerId) return true
                sectionGesture = null
                gesture.x = event.getX(event.actionIndex)
                gesture.y = event.getY(event.actionIndex)
                if (gesture.hit != null && !gesture.moved && hypot(gesture.x - gesture.downX, gesture.y - gesture.downY) > ViewConfiguration.get(context).scaledTouchSlop) gesture.moved = true
                finishSectionGesture(host, gesture)
                invalidate()
                return true
            }
            MotionEvent.ACTION_CANCEL -> {
                gesture ?: return false
                sectionGesture = null
                invalidate()
                return true
            }
            else -> return gesture != null
        }
    }

    /** The sheet y change of a drag in sheet px, and the view that maps it. */
    private fun sectionDragView(): SectionView {
        val doc = session.document
        val scale = displayedScale(width.toFloat(), doc.sourceWidth, camera.zoom)
        return SectionView(scale, camera.pageX, camera.pageY, resources.displayMetrics.density, doc.sourceWidth, doc.sourceHeight, width.toFloat(), height.toFloat())
    }

    private fun updateSectionDrag(gesture: SectionGesture) {
        val hit = gesture.hit ?: return
        val host = sectionHost ?: return
        val band = bands().firstOrNull { it.id == hit.id } ?: return
        val doc = session.document
        val view = sectionDragView()
        val dy = view.sheetY(gesture.y) - view.sheetY(gesture.downY)
        when (hit) {
            is SectionChromeHit.LeftEdge, is SectionChromeHit.RightEdge -> {
                val edgeX = (if (hit is SectionChromeHit.LeftEdge) band.left else band.right) * doc.sourceWidth
                val x = edgeX + (view.sheetX(gesture.x) - view.sheetX(gesture.downX))
                val edges = if (hit is SectionChromeHit.LeftEdge) draggedLeftEdge(band, x, doc.sourceWidth) else draggedRightEdge(band, x, doc.sourceWidth)
                gesture.left = edges.first
                gesture.right = edges.second
            }
            is SectionChromeHit.HeightBar -> gesture.guideY = host.sectionResizeGuide(hit.id, (band.bodyEnd + dy) / doc.sourceHeight)
            is SectionChromeHit.Grip -> gesture.guideY = host.sectionDragGuide(hit.id, view.sheetY(gesture.y) / doc.sourceHeight, (band.top + dy) / doc.sourceHeight)
            else -> Unit
        }
    }

    private fun finishSectionGesture(host: SectionHost, gesture: SectionGesture) {
        val doc = session.document
        val scale = displayedScale(width.toFloat(), doc.sourceWidth, camera.zoom)
        val view = SectionView(scale, camera.pageX, camera.pageY, resources.displayMetrics.density, doc.sourceWidth, doc.sourceHeight, width.toFloat(), height.toFloat())
        val hit = gesture.hit
        if (hit == null) {
            // Placing: the tap's place on the sheet, as 0-1 of its height.
            lastPlaceY = -1f
            val y = (view.sheetY(gesture.y) / doc.sourceHeight.coerceAtLeast(1.0)).coerceIn(0.0, 1.0)
            sectionPlacing = null
            host.placeSection(y, gesture.nested)
            return
        }
        when (hit) {
            is SectionChromeHit.Arrow -> if (!gesture.moved) host.toggleSection(hit.id)
            is SectionChromeHit.Menu -> if (!gesture.moved) host.openSectionMenu(hit.id)
            is SectionChromeHit.Pick -> if (!gesture.moved) host.toggleMergePick(hit.id)
            is SectionChromeHit.Title -> if (!gesture.moved) host.editSectionTitle(hit.id)
            is SectionChromeHit.HeightBar -> if (gesture.moved) {
                val band = bands().firstOrNull { it.id == hit.id } ?: return
                host.resizeSectionBody(hit.id, (band.bodyEnd + (view.sheetY(gesture.y) - view.sheetY(gesture.downY))) / doc.sourceHeight)
            }
            is SectionChromeHit.LeftEdge, is SectionChromeHit.RightEdge -> if (gesture.moved) {
                val band = bands().firstOrNull { it.id == hit.id } ?: return
                if (gesture.left != band.left || gesture.right != band.right) host.setSectionEdges(hit.id, gesture.left, gesture.right)
            }
            is SectionChromeHit.Grip -> if (gesture.moved) {
                val band = bands().firstOrNull { it.id == hit.id } ?: return
                host.dragSection(hit.id, view.sheetY(gesture.y) / doc.sourceHeight, (band.top + (view.sheetY(gesture.y) - view.sheetY(gesture.downY))) / doc.sourceHeight)
            }
        }
    }

    /**
     * Shows the sheet from px ([left], [top]) with [width] sheet px filling the view (a PDF page column), once the view
     * has a size.
     */
    fun focusSheet(left: Float, top: Float, width: Float) {
        if (this.width <= 0 || this.height <= 0) { pendingFocus = floatArrayOf(left, top, width); return }
        pendingFocus = null
        val doc = session.document
        val zoom = (doc.sourceWidth / width.coerceAtLeast(1f).toDouble()).toFloat()
        camera = clampInkCamera(InkCamera(zoom, left, top), this.width.toFloat(), this.height.toFloat(), doc.sourceWidth, doc.sourceHeight)
        invalidate()
    }

    /** The last [NoteEditorController.zoomResets] this view served. */
    var zoomResetSeen = 0

    /** Back to the whole sheet width, keeping the row at the top of the view. */
    fun resetZoom() {
        val doc = session.document
        camera = clampInkCamera(InkCamera(1f, 0f, camera.pageY), width.toFloat(), height.toFloat(), doc.sourceWidth, doc.sourceHeight)
        invalidate()
    }

    /** The sheet px at the top of the view (where a reader opened from here should start). */
    val sheetTop: Float get() = camera.pageY

    /** Moves the camera (by under a pixel) so tiles land on whole pixels and are blitted without resampling. */
    private fun snapToPixels(scale: Float) {
        if (scale <= 0f) return
        val x = kotlin.math.round(camera.pageX * scale) / scale
        val y = kotlin.math.round(camera.pageY * scale) / scale
        if (x == camera.pageX && y == camera.pageY) return
        val doc = session.document
        camera = clampInkCamera(InkCamera(camera.zoom, x, y), width.toFloat().coerceAtLeast(1f), height.toFloat().coerceAtLeast(1f), doc.sourceWidth, doc.sourceHeight)
    }

    override fun computeScroll() {
        if (!scroller.computeScrollOffset()) return
        val w = width.toFloat().coerceAtLeast(1f)
        val h = height.toFloat().coerceAtLeast(1f)
        val doc = session.document
        val flingScale = displayedScale(w, doc.sourceWidth, camera.zoom).coerceAtLeast(1e-6f)
        camera = clampInkCamera(
            InkCamera(camera.zoom, scroller.currX / flingScale, scroller.currY / flingScale),
            w, h, doc.sourceWidth, doc.sourceHeight,
        )
        postInvalidateOnAnimation()
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        val handled = touch(event)
        // A text box or a section being dragged holds the page still like the pen does (nothing may move it meanwhile).
        onPenDown?.invoke(drawing || textGesture != null || sectionGesture != null)
        return handled
    }

    private fun touch(event: MotionEvent): Boolean {
        detector.onTouchEvent(event)
        val stylusIndex = stylusIndex(event)
        val stylus = stylusIndex != null
        val now = event.eventTime
        if (stylus) {
            sawStylus = true
            palm = touchPalmState(palm, pointerSample(event, stylusIndex!!, if (event.actionMasked == MotionEvent.ACTION_MOVE) PointerAction.MOVE else actionOf(event)))
        } else if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
            if (palm.stylusDown) palm = palm.copy(stylusDown = false, lastStylusAt = now)
        }
        val allowNav = fingerMayNavigate(palm, now)
        val twoFingers = event.pointerCount >= 2 && !stylus
        val blockParent = !readOnly || camera.zoom > 1.05f || twoFingers
        parent?.requestDisallowInterceptTouchEvent(blockParent)
        if (stylus && event.actionMasked == MotionEvent.ACTION_DOWN) requestUnbufferedDispatch(event)
        if (!stylus && !allowNav) {
            stopInk()
            cancelSection()
            return true
        }
        if (twoFingers) {
            stopInk()
            cancelText()
            cancelSection()
            return handleNav(event)
        }
        // The pen lands while fingers move the page: they are the hand that holds it, and move nothing more until they lift.
        if (stylus && !readOnly && !panning && !textMode && (navigating || sectionPan)) {
            sectionPan = false
            endNav()
        }
        // A finger that left section chrome to scroll keeps scrolling until it lifts.
        if (sectionPan) {
            if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) sectionPan = false
            return handleNav(event)
        }
        // Section chrome (and a placing tap) take the whole pointer sequence before the text tool and the pen see it.
        if (handleSection(event, stylus)) return true
        if (!readOnly && textMode && textHost != null) {
            stopInk()
            return handleText(event, allowNav || stylus)
        }
        if (!readOnly) {
            val stylusDraw = stylusIndex != null
            val fingerDraw = !sawStylus && !panning && allowNav
            val toolPan = panning || (sawStylus && !stylus && camera.zoom > 1.05f)
            if ((stylusDraw || fingerDraw) && !toolPan) return handleInk(event, stylusIndex ?: 0, stylusDraw)
            stopInk()
            return handleNav(event)
        }
        stopInk()
        if (camera.zoom > 1.05f) return handleNav(event)
        if (event.actionMasked == MotionEvent.ACTION_UP) performClick()
        return true
    }

    private fun handleNav(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                abortFling()
                trackFingers(event)
                navigating = true
                if (fingers.size >= 2) beginPinch() else {
                    val remaining = fingers.values.firstOrNull()
                    lastX = remaining?.first ?: event.x
                    lastY = remaining?.second ?: event.y
                    velocity()?.addMovement(event)
                }
            }
            MotionEvent.ACTION_MOVE -> {
                trackFingers(event)
                if (fingers.size >= 2) {
                    val points = fingers.values.toList()
                    val centroid = fingerCentroid(points)
                    camera = pinchPan(
                        pinchCamera, pinchCx, pinchCy, pinchSpan,
                        centroid.first, centroid.second, fingerSpan(points).coerceAtLeast(1f),
                        width.toFloat(), height.toFloat(), session.document.sourceWidth, session.document.sourceHeight,
                    )
                } else if (fingers.size == 1) {
                    val point = fingers.values.first()
                    velocity()?.addMovement(event)
                    camera = panInkCamera(camera, point.first - lastX, point.second - lastY, width.toFloat(), height.toFloat(), session.document.sourceWidth, session.document.sourceHeight)
                    lastX = point.first
                    lastY = point.second
                }
                invalidate()
            }
            MotionEvent.ACTION_POINTER_UP -> {
                val lifted = event.getPointerId(event.actionIndex)
                fingers.remove(lifted)
                var index = 0
                while (index < event.pointerCount) {
                    val id = event.getPointerId(index)
                    if (id in fingers) fingers[id] = event.getX(index) to event.getY(index)
                    index += 1
                }
                if (fingers.size >= 2) beginPinch()
                else if (fingers.isEmpty()) endNav()
                else {
                    val remaining = fingers.values.firstOrNull()
                    lastX = remaining?.first ?: event.x
                    lastY = remaining?.second ?: event.y
                }
            }
            MotionEvent.ACTION_UP -> {
                trackFingers(event)
                if (fingers.size <= 1) fling(event)
                fingers.clear()
                navigating = false
                scheduleSettle()
                recycleVelocity()
                performClick()
                invalidate()
            }
            MotionEvent.ACTION_CANCEL -> {
                fingers.clear()
                navigating = false
                recycleVelocity()
                scheduleSettle()
                invalidate()
            }
        }
        return true
    }

    private fun endNav() {
        fingers.clear()
        navigating = false
        recycleVelocity()
        scheduleSettle()
    }

    private fun handleInk(event: MotionEvent, index: Int, stylus: Boolean): Boolean {
        abortFling()
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                if (event.actionIndex != index) return true
                // What a palm drew before the pen landed goes; a pen stroke whose end never came stays.
                stopInk()
                drawing = true
                onPenDown?.invoke(true)
                penPointer = if (stylus) event.getPointerId(index) else -1
                erasing = eraser || event.getToolType(index) == MotionEvent.TOOL_TYPE_ERASER ||
                    (stylus && event.buttonState and (MotionEvent.BUTTON_STYLUS_PRIMARY or MotionEvent.BUTTON_STYLUS_SECONDARY) != 0)
                liveHighlighter = highlighter && !erasing
                clip = null
                clipBlocked = false
                pieceOpen = false
                val pages = pageClip
                sheetStroke = pages == null && sheetBeneath()
                // The stray rule for the top 5 % is for the desktop's pointer events. Here it lost real ink: on a long
                // note or PDF that 5 % is screens of paper, and a stroke moving up into it lost its rest.
                session.topIsPaper = true
                // The paper beside a sheet does not move: a stroke ends on the edge it leaves, as on a PDF page.
                if (!erasing && sheetStroke) clip = PdfPageStrokeClip(PdfInkPage(0, 0.0, session.document.sourceWidth, PAPER_BELOW))
                if (!erasing && pages != null) {
                    val doc = session.document
                    val (nx, ny) = screenToNormalized(event.getX(index), event.getY(index), camera, width.toFloat(), doc.sourceWidth, doc.sourceHeight)
                    val at = pdfInkPageAt(pages, nx * doc.sourceWidth, ny * doc.sourceHeight)
                    if (at < 0) clipBlocked = true else clip = PdfPageStrokeClip(pages[at])
                }
                if (erasing) session.beginErase() else if (clip == null && !clipBlocked) session.beginStroke()
                drawSample(event, index)
            }
            MotionEvent.ACTION_MOVE -> if (drawing) {
                val drawIndex = if (penPointer >= 0) event.findPointerIndex(penPointer).takeIf { it >= 0 } ?: index else index
                for (history in 0 until event.historySize) drawSample(event, drawIndex, history)
                drawSample(event, drawIndex)
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP -> if (drawing && (penPointer < 0 || event.getPointerId(event.actionIndex) == penPointer || event.actionIndex == index)) {
                // Taken by the system, the pointer's last place is no place it wrote at.
                val revoked = android.os.Build.VERSION.SDK_INT >= 33 && (event.flags and MotionEvent.FLAG_CANCELED) != 0
                if (!revoked) {
                    drawSample(event, index)
                    endInk(stylus)
                    performClick()
                } else stopInk()
            }
            MotionEvent.ACTION_CANCEL -> stopInk()
        }
        invalidate()
        return true
    }

    private fun sample(event: MotionEvent, index: Int, history: Int = -1) {
        val doc = session.document
        val x = if (history < 0) event.getX(index) else event.getHistoricalX(index, history)
        val y = if (history < 0) event.getY(index) else event.getHistoricalY(index, history)
        val pressure = if (history < 0) event.getPressure(index) else event.getHistoricalPressure(index, history)
        val tilt = tiltDegrees(event.getAxisValue(MotionEvent.AXIS_TILT, index), event.getAxisValue(MotionEvent.AXIS_ORIENTATION, index))
        val mapped = screenToNormalized(x, y, camera, width.toFloat(), doc.sourceWidth, doc.sourceHeight)
        val point = StrokePoint(
            mapped.first, mapped.second,
            (if (history < 0) event.eventTime else event.getHistoricalEventTime(history)).toDouble(),
            pressure.toDouble().coerceIn(0.0, 1.0), tilt.first.toDouble(), tilt.second.toDouble(),
            if (penPointer >= 0) "pen" else if (event.getToolType(index) == MotionEvent.TOOL_TYPE_MOUSE) "mouse" else "touch",
        )
        if (erasing) { if (session.eraseSamples(listOf(point), 22.0, isoNow())) onChange(); return }
        if (clipBlocked) return
        val onSheet = if (sheetStroke) KEEP_THE_SHEET else null
        val pageClip = clip ?: run { session.addSample(point, onSheet); return }
        // Beside a sheet the clip sees where the pen is, off the paper too ([point] is already pulled onto it).
        val (px, py) = if (sheetStroke) sheetPoint(x, y) else point.x * doc.sourceWidth to point.y * doc.sourceHeight
        val step = pageClip.add(px, py)
        // An earlier sample may have made the page longer meanwhile: heights are read against the page as it is now.
        fun add(sample: StrokePoint) = session.addSample(sample.copy(y = sample.y * (doc.sourceHeight / session.document.sourceHeight)), onSheet)
        val edge = step.edge?.let { (ex, ey) -> point.copy(x = ex / doc.sourceWidth, y = ey / doc.sourceHeight) }
        if (step.end) {
            if (edge != null) add(edge)
            val finished = session.endStroke(strokeStyle(penPointer >= 0), isoNow())
            pieceOpen = false
            live.clear()
            onChange()
            finished?.let { onPenStroke?.invoke(it) }
        }
        if (step.start) {
            session.beginStroke()
            pieceOpen = true
            if (edge != null) add(edge)
        }
        if (step.append) add(point)
    }

    /** The stroke the pen draws now: the pen, or the desktop's Textmarker (an `art` stroke, as the desktop writes it). */
    private fun strokeStyle(stylus: Boolean): StrokeStyle =
        if (liveHighlighter) StrokeStyle(color = penColor, baseWidth = penWidth, pressureEnabled = false, brush = "highlighter", opacity = 1.0, purpose = "art")
        else StrokeStyle(color = penColor, baseWidth = penWidth, pressureEnabled = stylus)

    /** One text-tool gesture: what it started on, where, and whether it moved past the touch slop. */
    private class TextGesture(val hit: TextBoxOverlay.Hit?, val downX: Float, val downY: Float, val grab: ch.fasrv.fanotes.desk.NoteTextFieldGrab?, val startX: Double) {
        var moved = false
        var point: ch.fasrv.fanotes.desk.NoteLinkPoint? = null
        var width: Double? = null
    }

    private fun sheetPoint(x: Float, y: Float): Pair<Double, Double> {
        val doc = session.document
        val scale = displayedScale(width.toFloat(), doc.sourceWidth, camera.zoom).toDouble().coerceAtLeast(1e-6)
        return camera.pageX + x / scale to camera.pageY + y / scale
    }

    private fun handleText(event: MotionEvent, allowed: Boolean): Boolean {
        val host = textHost ?: return true
        val scale = displayedScale(width.toFloat(), session.document.sourceWidth, camera.zoom)
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                abortFling()
                if (!allowed) { textGesture = null; return true }
                val (x, y) = sheetPoint(event.x, event.y)
                val reach = 24.0 * resources.displayMetrics.density / scale
                val hit = textBoxes.hit(x, y, scale, reach)
                val field = when (hit) { is TextBoxOverlay.Hit.Box -> hit.field; else -> null }
                val grab = field?.let { host.textSurface?.grab(it, x, y) }
                textGesture = TextGesture(hit, event.x, event.y, grab, x)
                // Free paper: a drag scrolls the sheet, a tap places a box.
                if (hit == null) handleNav(event)
            }
            MotionEvent.ACTION_MOVE -> {
                val gesture = textGesture ?: return true
                if (!gesture.moved && hypot(event.x - gesture.downX, event.y - gesture.downY) > ViewConfiguration.get(context).scaledTouchSlop) gesture.moved = true
                val (x, y) = sheetPoint(event.x, event.y)
                when (val hit = gesture.hit) {
                    null -> handleNav(event)
                    is TextBoxOverlay.Hit.Resize -> if (gesture.moved) {
                        val surface = host.textSurface
                        if (surface != null) gesture.width = textBoxes.previewWidth(hit.field, surface.resizedWidth(hit.field, hit.field.width, x - gesture.startX))
                    }
                    is TextBoxOverlay.Hit.Box -> if (gesture.moved) gesture.grab?.let { gesture.point = textBoxes.previewMove(hit.field, it, x, y) }
                    is TextBoxOverlay.Hit.Task -> Unit
                }
                invalidate()
            }
            MotionEvent.ACTION_UP -> {
                val gesture = textGesture ?: return true
                textGesture = null
                val (x, y) = sheetPoint(event.x, event.y)
                when (val hit = gesture.hit) {
                    null -> {
                        handleNav(event)
                        if (!gesture.moved) {
                            // A tap beside the open box closes it; otherwise it places a new one.
                            if (host.selectedTextField != null) host.selectTextField(null) else host.placeTextField(x, y)
                        }
                    }
                    is TextBoxOverlay.Hit.Resize -> gesture.width?.let { host.resizeTextField(hit.field.id, it) }
                    is TextBoxOverlay.Hit.Box -> {
                        val target = gesture.point
                        if (gesture.moved && target != null) host.moveTextField(hit.field.id, target) else if (!gesture.moved) host.selectTextField(hit.field.id)
                    }
                    is TextBoxOverlay.Hit.Task -> if (!gesture.moved) host.toggleTextTask(hit.field.id, hit.line)
                }
                textBoxes.clearPreview()
                performClick()
                invalidate()
            }
            MotionEvent.ACTION_CANCEL -> {
                if (textGesture?.hit == null) handleNav(event)
                cancelText()
            }
        }
        return true
    }

    private fun cancelText() {
        if (textGesture == null) return
        textGesture = null
        textBoxes.clearPreview()
        invalidate()
    }

    private fun drawRuling(canvas: Canvas, doc: InkDocument, scale: Float) {
        val top = camera.pageY.coerceAtLeast(0f)
        val bottom = (camera.pageY + height / scale.coerceAtLeast(1e-6f)).coerceAtMost(doc.sourceHeight.toFloat())
        val left = camera.pageX.coerceAtLeast(0f)
        val right = (camera.pageX + width / scale.coerceAtLeast(1e-6f)).coerceAtMost(doc.sourceWidth.toFloat())
        val step = if (doc.paperStyle == "millimeter") 9f else 24f
        var y = (top / step).toInt() * step
        while (y <= bottom) {
            when (doc.paperStyle) {
                "dots", "" -> {
                    var x = (left / step).toInt() * step
                    while (x <= right) { canvas.drawCircle(x, y, 1.3f, rulingPaint); x += step }
                }
                "lines", "squares", "grid", "millimeter" -> canvas.drawLine(left, y, right, y, rulingPaint)
            }
            y += step
        }
        if (doc.paperStyle in listOf("squares", "grid", "millimeter")) {
            var x = (left / step).toInt() * step
            while (x <= right) { canvas.drawLine(x, top, x, bottom, rulingPaint); x += step }
        }
    }

    private fun beginPinch() {
        val points = fingers.values.toList()
        val centroid = fingerCentroid(points)
        pinchCamera = camera
        pinchSpan = fingerSpan(points).coerceAtLeast(1f)
        pinchCx = centroid.first
        pinchCy = centroid.second
    }

    private fun trackFingers(event: MotionEvent) {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                val index = event.actionIndex
                if (event.getToolType(index) == MotionEvent.TOOL_TYPE_STYLUS || event.getToolType(index) == MotionEvent.TOOL_TYPE_ERASER) return
                fingers[event.getPointerId(index)] = event.getX(index) to event.getY(index)
            }
            MotionEvent.ACTION_MOVE -> {
                var index = 0
                while (index < event.pointerCount) {
                    val id = event.getPointerId(index)
                    if (id in fingers) fingers[id] = event.getX(index) to event.getY(index)
                    index += 1
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> fingers.clear()
        }
    }

    private fun fling(event: MotionEvent) {
        val tracker = velocity() ?: return
        tracker.addMovement(event)
        tracker.computeCurrentVelocity(1000, ViewConfiguration.get(context).scaledMaximumFlingVelocity.toFloat())
        val vx = tracker.xVelocity
        val vy = tracker.yVelocity
        if (hypot(vx, vy) < ViewConfiguration.get(context).scaledMinimumFlingVelocity) return
        val w = width.toFloat().coerceAtLeast(1f)
        val h = height.toFloat().coerceAtLeast(1f)
        val doc = session.document
        val scale = displayedScale(w, doc.sourceWidth, camera.zoom).coerceAtLeast(1e-6f)
        val maxX = ((doc.sourceWidth.toFloat() - w / scale).coerceAtLeast(0f) * scale).toInt()
        val maxY = ((doc.sourceHeight.toFloat() - h / scale).coerceAtLeast(0f) * scale).toInt()
        scroller.fling((camera.pageX * scale).toInt(), (camera.pageY * scale).toInt(), -vx.toInt(), -vy.toInt(), 0, maxX, 0, maxY)
        postInvalidateOnAnimation()
    }

    private fun abortFling() {
        if (!scroller.isFinished) scroller.abortAnimation()
    }

    /** Puts what the pen or eraser has done so far into the note. */
    private fun endInk(stylus: Boolean) {
        var finished: InkStroke? = null
        when {
            erasing -> session.endErase()
            clipBlocked -> session.cancelStroke()
            clip != null -> if (pieceOpen) finished = session.endStroke(strokeStyle(stylus), isoNow()) else session.cancelStroke()
            else -> finished = session.endStroke(strokeStyle(stylus), isoNow())
        }
        drawing = false
        erasing = false
        clip = null
        clipBlocked = false
        pieceOpen = false
        live.clear()
        onChange()
        // Only a finished pen stroke can make room in a section body (an erase may split strokes too).
        finished?.let { onPenStroke?.invoke(it) }
        onPenDown?.invoke(false)
        showWholeWidthAgain()
    }

    /**
     * A sample that makes the page grow left, right or up must not move the paper under the pen: the view keeps its
     * scale and follows the paper put in. Without that the rest of the stroke landed elsewhere and was dropped as stray.
     */
    private fun drawSample(event: MotionEvent, index: Int, history: Int = -1) {
        val before = session.document
        sample(event, index, history)
        val after = session.document
        if (after.sourceWidth == before.sourceWidth && after.originX == before.originX && after.originY == before.originY) return
        if (zoomBeforeGrow == null) zoomBeforeGrow = camera.zoom
        camera = InkCamera(
            (camera.zoom.coerceIn(INK_ZOOM_MIN, INK_ZOOM_MAX) * (after.sourceWidth / before.sourceWidth)).toFloat(),
            camera.pageX + (after.originX - before.originX).toFloat(),
            camera.pageY + (after.originY - before.originY).toFloat(),
        )
        // The text boxes move with the paper at once, not only when the pen lifts.
        onChange()
    }

    /** After a stroke that grew the page: a view that showed the whole width before shows all of the wider page. */
    private fun showWholeWidthAgain() {
        val zoom = zoomBeforeGrow ?: return
        zoomBeforeGrow = null
        if (zoom > INK_ZOOM_MIN) return
        camera = clampInkCamera(InkCamera(INK_ZOOM_MIN, 0f, camera.pageY), width.toFloat().coerceAtLeast(1f), height.toFloat().coerceAtLeast(1f), session.document.sourceWidth, session.document.sourceHeight)
    }

    /** The note is being left while the pen is still down: the stroke ends where the pen is now, so that it is saved. */
    fun finishStroke() {
        if (!drawing) return
        endInk(penPointer >= 0)
        invalidate()
    }

    private fun velocity(): VelocityTracker? {
        if (velocity == null) velocity = VelocityTracker.obtain()
        return velocity
    }

    private fun recycleVelocity() {
        velocity?.recycle()
        velocity = null
    }

    /**
     * The gesture ends without the pen lifting (notification shade, a call, another tool): what the pen wrote stays, up to its last
     * sample. A finger's or a palm's stroke is dropped, and what it rubbed out comes back.
     */
    private fun stopInk() { if (drawing && penPointer >= 0) endInk(true) else cancelInk() }

    private fun cancelInk() {
        if (!drawing && !erasing) return
        session.cancelStroke()
        val back = session.cancelErase(isoNow())
        drawing = false
        erasing = false
        clip = null
        clipBlocked = false
        pieceOpen = false
        live.clear()
        if (back) { onChange(); invalidate() }
        onPenDown?.invoke(false)
        showWholeWidthAgain()
    }

    /** A finger or a palm rubs: [takeBackRubbing] would bring back all it took. */
    val handRubs: Boolean get() = erasing && penPointer < 0

    /**
     * The page is about to change under a hand that rubs. A finger's may be a palm's: what it took comes back. A pen means it:
     * what it took so far is a finished step, and it goes on with another one.
     */
    fun takeBackRubbing() { if (erasing) { if (penPointer < 0) cancelInk() else session.beginErase() } }

    private fun scheduleSettle() {
        removeCallbacks(settleCache)
        postDelayed(settleCache, 80)
    }

    private fun stylusIndex(event: MotionEvent): Int? =
        (0 until event.pointerCount).firstOrNull { event.getToolType(it) == MotionEvent.TOOL_TYPE_STYLUS || event.getToolType(it) == MotionEvent.TOOL_TYPE_ERASER }

    private fun actionOf(event: MotionEvent) = when (event.actionMasked) {
        MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> PointerAction.DOWN
        MotionEvent.ACTION_MOVE -> PointerAction.MOVE
        MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP -> PointerAction.UP
        else -> PointerAction.CANCEL
    }

    private fun pointerSample(event: MotionEvent, index: Int, action: PointerAction): PointerSample {
        val tool = when (event.getToolType(index)) {
            MotionEvent.TOOL_TYPE_STYLUS -> PointerTool.STYLUS
            MotionEvent.TOOL_TYPE_ERASER -> PointerTool.ERASER
            MotionEvent.TOOL_TYPE_FINGER -> PointerTool.FINGER
            MotionEvent.TOOL_TYPE_MOUSE -> PointerTool.MOUSE
            else -> PointerTool.UNKNOWN
        }
        return PointerSample(event.getPointerId(index), tool, action, event.getX(index), event.getY(index), event.getPressure(index), 0f, 0f, event.eventTime)
    }

    override fun performClick(): Boolean { super.performClick(); return true }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        removeCallbacks(settleCache)
        tiles.release()
        backdrop?.release()
        textBoxes.painter.clear()
        recycleVelocity()
    }
}
