package ch.fasrv.fanotes

import ch.fasrv.fanotes.ink.ART_BRUSHES
import ch.fasrv.fanotes.ink.DRAWING_WIDTH_MAX
import ch.fasrv.fanotes.ink.DRAWING_WIDTH_MIN
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.styleWithBrush

/**
 * The width last used with each brush of the drawing pen, so that a marker set to 14 is 14 again after a line with the pencil.
 * Desk setting `brush-widths`: `marker=14;highlighter=30`. A brush that is not in it starts with its own default.
 */
internal typealias BrushWidths = Map<String, Double>

internal fun decodeBrushWidths(raw: String?): BrushWidths = raw.orEmpty().split(';').mapNotNull { entry ->
    val brush = entry.substringBefore('=')
    val width = entry.substringAfter('=', "").toDoubleOrNull()?.takeIf { it.isFinite() }
    if (width == null || ART_BRUSHES.none { it.id == brush }) null else brush to width.coerceIn(DRAWING_WIDTH_MIN, DRAWING_WIDTH_MAX)
}.toMap()

internal fun encodeBrushWidths(widths: BrushWidths): String = widths.entries.joinToString(";") { "${it.key}=${Math.round(it.value * 100) / 100.0}" }

/** The style with another brush, at the width this brush was last used with. */
internal fun StrokeStyle.withBrush(id: String, widths: BrushWidths): StrokeStyle =
    styleWithBrush(this, id).let { next -> widths[next.brush]?.let { next.copy(baseWidth = it) } ?: next }
