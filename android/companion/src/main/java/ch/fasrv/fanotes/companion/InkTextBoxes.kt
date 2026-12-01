package ch.fasrv.fanotes.companion

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_MIN_HEIGHT_EM
import ch.fasrv.fanotes.desk.NoteLinkPoint
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.NoteTextFieldBox
import ch.fasrv.fanotes.desk.NoteTextFieldGrab
import ch.fasrv.fanotes.desk.NoteTextFieldSurface
import kotlin.math.max

/** The open note's text boxes as the ink view shows and edits them; the editor owns them (see NoteEditorController). */
interface TextBoxHost {
    val textFields: List<NoteTextField>
    /** Where boxes sit on this note; null while the sheet is not laid out (a PDF whose pages are still measured). */
    val textSurface: NoteTextFieldSurface?
    val selectedTextField: String?
    fun selectTextField(id: String?)
    /** A tap on free paper with the text tool: a new box with its top-left corner at sheet px ([x], [y]). */
    fun placeTextField(x: Double, y: Double)
    fun moveTextField(id: String, point: NoteLinkPoint)
    fun resizeTextField(id: String, width: Double)
    fun toggleTextTask(id: String, line: Int)
}

/**
 * Draws the note's text boxes over the ink (sheet px, the view's canvas already scaled) and works out what a touch with
 * the text tool means: the resize handle of the open box, a task box, a box (tap: edit, drag: move) or free paper.
 * A drag is shown as a preview and handed to the host once, when the finger or pen lifts.
 */
internal class TextBoxOverlay(private val placeholder: () -> String) {
    val painter = TextBoxPainter()
    var host: TextBoxHost? = null
    /** The box being dragged or resized, as it is shown until the gesture ends. */
    private var preview: NoteTextField? = null
    private val handlePaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val handleBox = RectF()

    sealed class Hit {
        data class Resize(val field: NoteTextField) : Hit()
        data class Task(val field: NoteTextField, val line: Int) : Hit()
        data class Box(val field: NoteTextField) : Hit()
    }

    private fun fieldsShown(): List<NoteTextField> {
        val list = host?.textFields.orEmpty()
        val moving = preview ?: return list
        return list.map { if (it.id == moving.id) moving else it }
    }

    fun layoutOf(field: NoteTextField, box: NoteTextFieldBox): TextBoxPainter.BoxLayout {
        val font = box.fontPx.toFloat()
        return painter.layout(field, box.width.toFloat(), font, (NOTE_TEXT_FIELD_MIN_HEIGHT_EM * box.fontPx).toFloat())
    }

    /** Draws every box on the viewport [left]..[right] × [top]..[bottom] (sheet px) at [scale] screen px per sheet px. */
    fun draw(canvas: Canvas, scale: Float, left: Float, top: Float, right: Float, bottom: Float, accent: Int) {
        val host = host ?: return
        val surface = host.textSurface ?: return
        val fields = fieldsShown()
        if (fields.isEmpty()) return
        val hair = 1f / scale.coerceAtLeast(1e-3f)
        val selected = host.selectedTextField
        for (field in fields) {
            val box = surface.box(field) ?: continue
            if (box.left > right || box.top > bottom || box.left + box.width < left) continue
            val layout = layoutOf(field, box)
            if (box.top + layout.height < top) continue
            val on = field.id == selected
            painter.draw(canvas, layout, field, box.left.toFloat(), box.top.toFloat(), hair, placeholder(), box.fontPx.toFloat(), on, accent)
            if (on) drawHandle(canvas, box, layout, hair, accent)
        }
        painter.retain(fields.mapTo(HashSet()) { it.id })
    }

    /** The resize grip on the right edge of the open box: 10 × 28 dp on screen. */
    private fun handleRect(box: NoteTextFieldBox, layout: TextBoxPainter.BoxLayout, hair: Float, density: Float = 1f): RectF {
        val w = 10f * hair * density
        val h = max(28f * hair * density, layout.height * 0.4f).coerceAtMost(layout.height)
        val x = (box.left + layout.width).toFloat()
        val y = box.top.toFloat() + layout.height / 2
        handleBox.set(x - w / 2, y - h / 2, x + w / 2, y + h / 2)
        return handleBox
    }

    var density = 1f

    private fun drawHandle(canvas: Canvas, box: NoteTextFieldBox, layout: TextBoxPainter.BoxLayout, hair: Float, accent: Int) {
        val rect = handleRect(box, layout, hair, density)
        handlePaint.color = accent
        canvas.drawRoundRect(rect, rect.width() / 2, rect.width() / 2, handlePaint)
    }

    /** What lies under sheet px ([x], [y]); [reach] is how far around a small target still counts (sheet px). */
    fun hit(x: Double, y: Double, scale: Float, reach: Double): Hit? {
        val host = host ?: return null
        val surface = host.textSurface ?: return null
        val hair = 1f / scale.coerceAtLeast(1e-3f)
        val fields = host.textFields
        host.selectedTextField?.let { id ->
            val field = fields.firstOrNull { it.id == id } ?: return@let
            val box = surface.box(field) ?: return@let
            val grip = RectF(handleRect(box, layoutOf(field, box), hair, density))
            grip.inset(-reach.toFloat(), -reach.toFloat() / 2)
            if (grip.contains(x.toFloat(), y.toFloat())) return Hit.Resize(field)
        }
        for (field in fields.asReversed()) {
            val box = surface.box(field) ?: continue
            val layout = layoutOf(field, box)
            val localX = (x - box.left).toFloat()
            val localY = (y - box.top).toFloat()
            if (field.text.isNotEmpty()) {
                val task = layout.hits.firstOrNull { it.taskLine > 0 && RectF(it.rect).apply { inset(-reach.toFloat() / 2, -reach.toFloat() / 2) }.contains(localX, localY) }
                if (task != null) return Hit.Task(field, task.taskLine)
            }
            if (localX >= 0 && localX <= layout.width && localY >= 0 && localY <= layout.height) return Hit.Box(field)
        }
        return null
    }

    /** Shows [field] moved to where [grab] puts it for the pointer at sheet px ([x], [y]). */
    fun previewMove(field: NoteTextField, grab: NoteTextFieldGrab, x: Double, y: Double): NoteLinkPoint? {
        val surface = host?.textSurface ?: return null
        val target = surface.moveTarget(grab, x, y) ?: return null
        preview = field.copy(page = target.page, x = target.x, y = target.y, aspect = surface.sheetAspect, side = false)
        return target
    }

    /** Shows [field] [width] wide (a page fraction, kept in the desktop range). */
    fun previewWidth(field: NoteTextField, width: Double): Double {
        val clean = width.coerceIn(0.12, 0.92)
        preview = field.copy(width = clean)
        return clean
    }

    fun clearPreview() { preview = null }
}
