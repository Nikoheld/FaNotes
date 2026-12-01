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

/** Native phone paper; all stored points use the shared 0–1 contract. */
class CompanionInkView(context: Context, val session: InkSession, private val onChange: () -> Unit) : View(context) {
    var eraser = false
    var panning = false
    var readOnly = false
    var penColor = DEFAULT_PEN_COLOR
    var penWidth = DEFAULT_PEN_WIDTH
    private var camera = InkCamera()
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
        if (session.document.strokes !== tiles.strokes) invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        camera = clampInkCamera(camera, w.toFloat().coerceAtLeast(1f), h.toFloat().coerceAtLeast(1f), session.document.sourceWidth, session.document.sourceHeight)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat().coerceAtLeast(1f)
        val h = height.toFloat().coerceAtLeast(1f)
        canvas.drawRect(0f, 0f, w, h, paperPaint)
        val doc = session.document
        val scale = displayedScale(w, doc.sourceWidth, camera.zoom)
        val pinching = fingers.size >= 2
        if (!navigating && !pinching && scroller.isFinished) snapToPixels(scale)
        canvas.save()
        canvas.translate(-camera.pageX * scale, -camera.pageY * scale)
        canvas.scale(scale, scale)
        drawRuling(canvas, doc, scale)
        canvas.restore()
        // The strokes and the page size always come from the same document, so a grow mid-stroke never misplaces ink.
        tiles.setContent(doc.strokes, doc.sourceWidth, doc.sourceHeight, doc.originX, doc.originY, session.lastDelta)
        tiles.draw(canvas, scale, camera.pageX, camera.pageY, width.coerceAtLeast(1), height.coerceAtLeast(1), settled = !pinching)
        val pending = tiles.pendingStrokes
        val showLive = drawing && !erasing
        if (pending.isEmpty() && !showLive) return
        canvas.save()
        canvas.translate(-camera.pageX * scale, -camera.pageY * scale)
        canvas.scale(scale, scale)
        // Strokes just committed whose tiles are still being drawn; then the stroke under the pen.
        for (stroke in pending) painter.draw(canvas, stroke, doc.sourceWidth, doc.sourceHeight)
        if (showLive) {
            live.sync(session.livePoints, doc.sourceWidth, doc.sourceHeight, penWidth, penPointer >= 0)
            painter.drawLive(canvas, live, penColor, penWidth)
        }
        canvas.restore()
    }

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
            cancelInk()
            return true
        }
        if (twoFingers) {
            cancelInk()
            return handleNav(event)
        }
        if (!readOnly) {
            val stylusDraw = stylusIndex != null
            val fingerDraw = !sawStylus && !panning && allowNav
            val toolPan = panning || (sawStylus && !stylus && camera.zoom > 1.05f)
            if ((stylusDraw || fingerDraw) && !toolPan) return handleInk(event, stylusIndex ?: 0, stylusDraw)
            cancelInk()
            return handleNav(event)
        }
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
                    if (id != lifted) fingers[id] = event.getX(index) to event.getY(index)
                    index += 1
                }
                if (fingers.size >= 2) beginPinch()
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

    private fun handleInk(event: MotionEvent, index: Int, stylus: Boolean): Boolean {
        abortFling()
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                if (event.actionIndex != index) return true
                drawing = true
                penPointer = if (stylus) event.getPointerId(index) else -1
                erasing = eraser || event.getToolType(index) == MotionEvent.TOOL_TYPE_ERASER ||
                    (stylus && event.buttonState and (MotionEvent.BUTTON_STYLUS_PRIMARY or MotionEvent.BUTTON_STYLUS_SECONDARY) != 0)
                if (erasing) session.beginErase() else session.beginStroke()
                sample(event, index)
            }
            MotionEvent.ACTION_MOVE -> if (drawing) {
                val drawIndex = if (penPointer >= 0) event.findPointerIndex(penPointer).takeIf { it >= 0 } ?: index else index
                for (history in 0 until event.historySize) sample(event, drawIndex, history)
                sample(event, drawIndex)
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP -> if (drawing && (penPointer < 0 || event.getPointerId(event.actionIndex) == penPointer || event.actionIndex == index)) {
                sample(event, index)
                if (erasing) session.endErase() else session.endStroke(StrokeStyle(color = penColor, baseWidth = penWidth, pressureEnabled = stylus), isoNow())
                drawing = false
                erasing = false
                live.clear()
                onChange()
                performClick()
            }
            MotionEvent.ACTION_CANCEL -> cancelInk()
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
        if (erasing) { if (session.eraseSamples(listOf(point), 22.0, isoNow())) onChange() } else session.addSample(point)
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

    private fun velocity(): VelocityTracker? {
        if (velocity == null) velocity = VelocityTracker.obtain()
        return velocity
    }

    private fun recycleVelocity() {
        velocity?.recycle()
        velocity = null
    }

    private fun cancelInk() {
        if (!drawing && !erasing) return
        session.cancelStroke()
        session.endErase()
        drawing = false
        erasing = false
        live.clear()
    }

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
        recycleVelocity()
    }
}
