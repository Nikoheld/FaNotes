package ch.fasrv.fanotes

import ch.fasrv.fanotes.desk.NoteTextField

/**
 * The height a text box is drawn with, in sheet px: its Markdown laid out at the box's own width (the wrapped lines, the
 * heading sizes and the gaps between blocks), as [NoteTextBoxPainter] draws it. A section edit needs it to know which
 * boxes lie inside a body; counting one line per source line measured a wrapped box too short.
 *
 * The layout runs at one sheet px per pixel, with the same minimum width (96) and height (38) the view applies.
 */
internal fun noteTextBoxHeightPx(painter: NoteTextBoxPainter, field: NoteTextField, sourceWidth: Double): Double {
    val boxWidth = maxOf(96.0, field.width * sourceWidth).toFloat()
    val layout = painter.layout(field, boxWidth, field.fontSize.toFloat().coerceAtLeast(12f), 38f, android.graphics.Typeface.DEFAULT, 48f)
    return maxOf(38.0, layout.height.toDouble())
}
