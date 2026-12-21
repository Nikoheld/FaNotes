package ch.fasrv.fanotes

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.util.Base64
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import ch.fasrv.fanotes.desk.AI_PICTURE_MAX_CHARS
import ch.fasrv.fanotes.desk.AiPicture
import ch.fasrv.fanotes.desk.aiAreaRect
import ch.fasrv.fanotes.desk.aiPictureScale
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.math.max
import kotlin.math.roundToInt

/*
 * "Select an area" for the AI actions: a frame dragged over the page becomes a picture that is painted from the note's
 * own data. Nothing outside the frame is in it, and the note is only read.
 */

/**
 * The picture of an area. [readText] gives what can be read in it without a picture; it runs only when a model takes no
 * pictures. [box] makes the text box an answer goes into, below the area.
 */
class AreaPicture(
    val picture: AiPicture,
    val preview: Bitmap,
    val readText: suspend () -> String,
    val box: (String) -> ch.fasrv.fanotes.desk.NoteTextField?,
)

/** The widest a PDF page is rendered for a picture; a page this wide needs about 50 MB for a moment. */
private const val MAX_PAGE_WIDTH = 3000

/** The size a picture of [area] gets, as pixels per view pixel. */
fun areaScale(area: RectF): Float = aiPictureScale(area.width(), area.height())

/** How wide the PDF page behind an area is rendered so it is as sharp as the rest of the picture. */
fun areaPageWidth(widthPx: Float, scale: Float): Int = (widthPx * scale).roundToInt().coerceIn(1, MAX_PAGE_WIDTH)

/** PNG keeps thin lines exact; a picture that would be too large becomes a JPEG and is made smaller step by step. Null when nothing fits. */
fun encodeAreaPicture(bitmap: Bitmap, limit: Int = AI_PICTURE_MAX_CHARS): AiPicture? {
    fun encode(source: Bitmap, format: Bitmap.CompressFormat, quality: Int): String {
        val out = ByteArrayOutputStream()
        source.compress(format, quality, out)
        return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }
    encode(bitmap, Bitmap.CompressFormat.PNG, 100).let { if (it.length <= limit) return AiPicture("image/png", it) }
    var current = bitmap
    while (current.width >= 64 && current.height >= 8) {
        for (quality in intArrayOf(92, 82)) encode(current, Bitmap.CompressFormat.JPEG, quality).let { if (it.length <= limit) return AiPicture("image/jpeg", it) }
        current = Bitmap.createScaledBitmap(current, (current.width * 0.75f).roundToInt().coerceAtLeast(1), (current.height * 0.75f).roundToInt().coerceAtLeast(1), true)
    }
    return null
}

/** Paints [area] (view px) of the page. [fields] are the editors lying over the sheet; their cursor and selection are left out. */
internal fun paintArea(ink: InkSurfaceView, fields: List<EditText>, background: Int, area: RectF, pdfPages: Map<Int, Bitmap>): Bitmap {
    val scale = areaScale(area)
    val bitmap = Bitmap.createBitmap((area.width() * scale).roundToInt().coerceAtLeast(1), (area.height() * scale).roundToInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
    bitmap.eraseColor(background)
    val canvas = Canvas(bitmap)
    canvas.scale(bitmap.width / area.width(), bitmap.height / area.height())
    canvas.translate(-area.left, -area.top)
    canvas.save()
    canvas.translate(ink.left.toFloat(), ink.top.toFloat())
    ink.paintSheet(canvas, pdfPages)
    canvas.restore()
    for (field in fields) {
        if (field.visibility != View.VISIBLE || field.width <= 0) continue
        val cursor = field.isCursorVisible
        val highlight = field.highlightColor
        field.isCursorVisible = false
        field.highlightColor = Color.TRANSPARENT
        canvas.save()
        canvas.translate(field.left.toFloat(), field.top.toFloat())
        canvas.concat(field.matrix)
        canvas.clipRect(0f, 0f, field.width.toFloat(), field.height.toFloat())
        canvas.translate(-field.scrollX.toFloat(), -field.scrollY.toFloat())
        try {
            field.draw(canvas)
        } finally {
            canvas.restore()
            field.isCursorVisible = cursor
            field.highlightColor = highlight
        }
    }
    return bitmap
}

/** The typed lines of [field] that lie in [area] (view px), read from its layout. A turned sheet gives none. */
internal fun typedTextIn(field: EditText, area: RectF): String {
    val layout = field.layout ?: return ""
    if (field.visibility != View.VISIBLE || field.rotation != 0f) return ""
    val top = field.top + field.translationY + field.totalPaddingTop - field.scrollY
    val left = field.left + field.translationX + field.totalPaddingLeft - field.scrollX
    val text = field.text ?: return ""
    val lines = (0 until layout.lineCount).filter { line ->
        val middle = top + (layout.getLineTop(line) + layout.getLineBottom(line)) / 2f
        middle in area.top..area.bottom && left + layout.getLineRight(line) >= area.left && left + layout.getLineLeft(line) <= area.right
    }.map { text.subSequence(layout.getLineStart(it), layout.getLineEnd(it)).toString().trimEnd() }
    return lines.joinToString("\n").replace(Regex("<!--[\\s\\S]*?-->"), "").trim()
}

/** The layer for dragging the frame. It lies over the page, so finger, pen and mouse draw no ink and move nothing. */
@SuppressLint("ViewConstructor")
internal class AreaSelectView(context: Context, private val onSelect: (RectF) -> Unit, private val onCancel: () -> Unit) : FrameLayout(context) {
    private val unit = resources.displayMetrics.density
    private val shade = Paint().apply { color = Color.argb(60, 10, 12, 20) }
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 2f * unit; color = Color.rgb(42, 111, 151) }
    private var pointer = MotionEvent.INVALID_POINTER_ID
    /** The frame is taken and being painted: it stays visible and takes no new drag. */
    var busy = false
        set(value) { field = value; invalidate() }
    private val start = FloatArray(2)
    private val end = FloatArray(2)

    val hint = LinearLayout(context).apply {
        gravity = Gravity.CENTER_VERTICAL
        setPadding((14 * unit).toInt(), 0, 0, 0)
        elevation = 6f * unit
    }

    init {
        setWillNotDraw(false)
        isFocusable = true
        isFocusableInTouchMode = true
        isClickable = true
        contentDescription = ch.fasrv.fanotes.desk.ChromeText.ui("Bereich für die AI auswählen")
        addView(hint, LayoutParams(LayoutParams.WRAP_CONTENT, (48 * unit).toInt(), Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply { topMargin = (12 * unit).toInt() })
    }

    /** The line that says what to do, and the button that ends the selection. */
    fun showHint(icon: android.graphics.drawable.Drawable, iconSize: Int, ink: Int, paper: Int, accent: Int) {
        line.color = accent
        hint.background = android.graphics.drawable.GradientDrawable().apply { cornerRadius = 24f * unit; setColor(paper) }
        hint.removeAllViews()
        hint.addView(TextView(context).apply { text = ch.fasrv.fanotes.desk.ChromeText.ui("Rahmen um den Bereich ziehen"); textSize = 14f; setTextColor(ink) })
        hint.addView(ImageView(context).apply {
            setImageDrawable(icon)
            val pad = ((48 * unit).toInt() - iconSize) / 2
            setPadding(pad, pad, pad, pad)
            scaleType = ImageView.ScaleType.FIT_XY
            isClickable = true
            contentDescription = ch.fasrv.fanotes.desk.ChromeText.ui("Auswahl abbrechen")
            setOnClickListener { onCancel() }
        }, LinearLayout.LayoutParams((48 * unit).toInt(), (48 * unit).toInt()))
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (busy) return true
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                pointer = event.getPointerId(0)
                start[0] = event.x; start[1] = event.y
                end[0] = event.x; end[1] = event.y
                hint.visibility = INVISIBLE
            }
            MotionEvent.ACTION_MOVE -> event.findPointerIndex(pointer).takeIf { it >= 0 }?.let { end[0] = event.getX(it); end[1] = event.getY(it) }
            // A second finger is a slip or a palm: the frame starts again.
            MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_CANCEL -> reset()
            MotionEvent.ACTION_UP -> if (pointer != MotionEvent.INVALID_POINTER_ID) {
                end[0] = event.x; end[1] = event.y
                val rect = aiAreaRect(start[0], start[1], end[0], end[1], width.toFloat(), height.toFloat(), 16f * unit)
                reset()
                hint.visibility = if (rect == null) VISIBLE else INVISIBLE
                if (rect != null) onSelect(RectF(rect[0], rect[1], rect[2], rect[3]))
            }
        }
        invalidate()
        return true
    }

    override fun onGenericMotionEvent(event: MotionEvent): Boolean = true

    private fun reset() {
        pointer = MotionEvent.INVALID_POINTER_ID
        hint.visibility = VISIBLE
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode != KeyEvent.KEYCODE_ESCAPE) return super.onKeyDown(keyCode, event)
        onCancel()
        return true
    }

    override fun onDraw(canvas: Canvas) {
        if (pointer == MotionEvent.INVALID_POINTER_ID && !busy) {
            canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), shade)
            return
        }
        val left = max(0f, minOf(start[0], end[0])); val right = minOf(width.toFloat(), maxOf(start[0], end[0]))
        val top = max(0f, minOf(start[1], end[1])); val bottom = minOf(height.toFloat(), maxOf(start[1], end[1]))
        canvas.drawRect(0f, 0f, width.toFloat(), top, shade)
        canvas.drawRect(0f, bottom, width.toFloat(), height.toFloat(), shade)
        canvas.drawRect(0f, top, left, bottom, shade)
        canvas.drawRect(right, top, width.toFloat(), bottom, shade)
        canvas.drawRect(left, top, right, bottom, line)
    }
}

/** Runs "select an area" on one page: the layer, the picture, and what belongs to it. [done] gets null when no picture could be made. */
internal class AreaSelection(
    private val page: FrameLayout,
    private val ink: InkSurfaceView,
    private val editor: EditText,
    private val background: () -> Int,
    private val readInk: suspend (List<ch.fasrv.fanotes.ink.InkStroke>) -> String,
    private val done: (AreaPicture?) -> Unit,
) {
    private var layer: AreaSelectView? = null
    private var job: kotlinx.coroutines.Job? = null
    private val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Main.immediate + kotlinx.coroutines.SupervisorJob())
    var onChange: (Boolean) -> Unit = {}
    val active: Boolean get() = layer != null

    fun start(dark: Boolean, accent: Int) {
        if (active) return
        val view = AreaSelectView(page.context, ::take, ::cancel)
        val colour = if (dark) 0xFFEDEDEC.toInt() else 0xFF252630.toInt()
        val size = (20 * page.resources.displayMetrics.density).toInt()
        view.showHint(PenIconDrawable("x", colour).apply { setBounds(0, 0, size, size) }, size, colour, if (dark) 0xFF2A2A2A.toInt() else Color.WHITE, accent)
        view.elevation = 60f
        layer = view
        page.addView(view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        view.requestFocus()
        onChange(true)
    }

    fun cancel() {
        job?.cancel()
        close()
    }

    private fun close() {
        val view = layer ?: return
        layer = null
        page.removeView(view)
        page.requestFocus()
        onChange(false)
    }

    /** The layer stays until the page is painted, so nothing can move under the frame meanwhile. */
    private fun take(area: RectF) {
        layer?.busy = true
        job = scope.launch {
            val result = try {
                picture(area)
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (_: Exception) {
                null
            } catch (_: OutOfMemoryError) {
                null
            }
            done(result)
        }
    }

    private suspend fun picture(area: RectF): AreaPicture? {
        val onInk = RectF(area).apply { offset(-ink.left.toFloat(), -ink.top.toFloat()) }
        val scale = areaScale(area)
        val shown = ink.pdfPagesAt(onInk)
        val pages = withContext(Dispatchers.IO) {
            shown.associate { it.page to it.store.renderCopy(it.page - 1, areaPageWidth(it.widthPx, scale)) }
        }
        // A page that could not be drawn would be a blank sheet in the picture: no picture is better than a wrong one.
        if (pages.values.any { it == null }) { close(); return null }
        val bitmap = try {
            paintArea(ink, listOf(editor), background(), area, pages.mapValues { it.value!! })
        } finally {
            pages.values.forEach { it?.recycle() }
        }
        val inside = ink.areaTest(onInk)
        val typed = listOf(typedTextIn(editor, area), ink.typedTextWhere(inside)).filter { it.isNotBlank() }
        val strokes = ink.strokesWhere(inside)
        close()
        val encoded = withContext(Dispatchers.Default) { encodeAreaPicture(bitmap) } ?: return null
        return AreaPicture(
            picture = encoded,
            preview = bitmap,
            readText = {
                val printed = shown.map { pdf -> suspendCancellableCoroutine<String> { next -> ink.pdfText.wordsWhere(pdf.page, inside) { text -> if (next.isActive) next.resumeWith(Result.success(text)) } } }
                val written = if (strokes.isEmpty()) "" else runCatching { readInk(strokes) }.getOrDefault("")
                (typed + printed + written).filter { it.isNotBlank() }.joinToString("\n").trim()
            },
            box = { text -> ink.textFieldAt(onInk.left, onInk.bottom + 8f * page.resources.displayMetrics.density, text) },
        )
    }
}
