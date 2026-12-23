package ch.fasrv.fanotes

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.MotionEvent
import android.view.View
import ch.fasrv.fanotes.desk.ChromeText

/**
 * A handle of the open text box: the left one moves the box (desktop "Textfeld verschieben"), the right one changes its
 * width ("Textfeldbreite ändern"). A 44 dp target for a finger or the pen; it never takes the focus, so the box stays
 * open while it is dragged.
 */
@SuppressLint("ViewConstructor")
internal class NoteTextBoxHandle(context: Context, val moves: Boolean) : View(context) {
    /** Every touch on the handle, in screen coordinates ([MotionEvent.getRawX]): the handle itself moves along. */
    var onDrag: (MotionEvent) -> Unit = {}
    private val icon = if (moves) PenIconDrawable("move", 0) else null
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }

    init {
        contentDescription = ChromeText.ui(if (moves) "Textfeld verschieben" else "Textfeldbreite ändern")
        isFocusable = false
        isFocusableInTouchMode = false
        visibility = GONE
    }

    fun applyColors(colors: PenChromeColors) {
        if (fill.color == (if (moves) colors.panel else colors.accent) && icon?.color == (if (moves) colors.ink else null)) return
        fill.color = if (moves) colors.panel else colors.accent
        edge.color = colors.border
        icon?.color = colors.ink
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        val dp = resources.displayMetrics.density
        val x = width / 2f
        val y = height / 2f
        if (icon == null) {
            // On the edge of the box, which lies [INSIDE_DP] from the left of the target.
            val line = INSIDE_DP * dp
            canvas.drawRoundRect(line - 3 * dp, y - 14 * dp, line + 3 * dp, y + 14 * dp, 3 * dp, 3 * dp, fill)
            return
        }
        edge.strokeWidth = dp
        canvas.drawCircle(x, y, 14 * dp, fill)
        canvas.drawCircle(x, y, 14 * dp, edge)
        val half = (9 * dp).toInt()
        icon.setBounds(x.toInt() - half, y.toInt() - half, x.toInt() + half, y.toInt() + half)
        icon.draw(canvas)
    }

    /** Dragging only: a tap does nothing. */
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) parent?.requestDisallowInterceptTouchEvent(true)
        onDrag(event)
        return true
    }

    companion object {
        const val TOUCH_DP = 44
        /** How far the target reaches into the box; the rest lies beside it, so the words stay free. */
        const val INSIDE_DP = 8
        /** Empty margin around the drawn circle of the move handle. */
        const val CIRCLE_MARGIN_DP = 8
    }
}
