package ch.fasrv.fanotes.companion

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import ch.fasrv.fanotes.commute.*
import ch.fasrv.fanotes.schulnetz.WidgetSpan
import ch.fasrv.fanotes.schulnetz.linkedChange
import ch.fasrv.fanotes.schulnetz.minutesUntil

/** What the commute widget has to say. */
internal sealed interface CommuteWidgetContent {
    /** The routes (or the first board of a route) have not been read yet. */
    data class Loading(val route: Route? = null) : CommuteWidgetContent
    data object NoRoute : CommuteWidgetContent
    /**
     * The board offers no trip. [departed]: it had trips and all of them have left (the saved answer ran out, the widget asks the
     * server for the next ones), rather than the server finding none; [stale] then always says how old it is.
     */
    data class NoConnection(val route: Route, val stale: String, val departed: Boolean = false) : CommuteWidgetContent
    data class Trips(
        val route: Route,
        val board: RouteBoard,
        /** The trips that have not left, by departure: a cancelled trip and its alternative stand next to each other. */
        val rows: List<CommuteRow>,
        /** Pinned-route remark, empty for an ordinary route. */
        val pinNote: String,
        /** "As of 07:02" or "Offline" when the data is old; empty when fresh. */
        val stale: String,
        val target: String,
        /** The trip a tap opens: the [lead]. */
        val shown: Trip?,
        /** Both ways from now: the outbound rows and the rows of the way back, shared out by [bothWaysRows]. */
        val sides: Pair<List<CommuteRow>, List<CommuteRow>>? = null,
        /** When the content was made; countdowns count from here. */
        val now: Long = 0L,
    ) : CommuteWidgetContent {
        /** The rows to draw when [space] of them fit (both ways: shared out between the directions). */
        fun rowsFor(space: Int): List<CommuteRow> = sides?.let { bothWaysRows(it.first, it.second, space) } ?: rows.take(space)

        private val leadIndex: Int get() = rows.indexOfFirst { !it.unusable() }.takeIf { it >= 0 } ?: 0

        /**
         * The trip to take: the first one that runs. Trips before it that do not run are folded into it ([replaced]),
         * so a cancelled trip and its alternative read as one line, "07:20 instead of 07:05". Null for both ways.
         */
        val lead: CommuteRow? get() = if (sides == null) rows.getOrNull(leadIndex) else null

        /** The trip the [lead] replaces (the last one before it that does not run); null when nothing was skipped. */
        val replaced: CommuteRow? get() = if (sides == null && leadIndex > 0) rows[leadIndex - 1] else null

        /** The rows of a list: from the lead on (without it when a hero card shows it), or both ways shared out. */
        fun listRows(space: Int, withHero: Boolean): List<CommuteRow> =
            if (sides != null) bothWaysRows(sides.first, sides.second, space) else rows.drop(leadIndex).drop(if (withHero) 1 else 0).take(space)

        /** How many list rows there are at most. */
        fun listSize(withHero: Boolean): Int =
            if (sides != null) sides.first.size + sides.second.size else (rows.size - leadIndex - if (withHero) 1 else 0).coerceAtLeast(0)

        /** When to leave school for the lead trip of a last-lesson route (its walking time); null otherwise. */
        val leaveMs: Long? get() = lead?.let { leaveAtMs(route, it) }

        /** When the shown rows change because one has left; null when nothing is ahead. */
        fun refreshAt(now: Long): Long? = commuteRefreshAt(rows + sides?.first.orEmpty() + sides?.second.orEmpty(), now)

        /** When to draw again: a trip left, a shown countdown flips its minute, or the first trip enters the countdown horizon. */
        fun tickAt(now: Long): Long? = commuteTickAt(sides?.let { (it.first + it.second).sortedBy { r -> r.departMs ?: Long.MAX_VALUE } } ?: rows, now, leaveMs)
    }
}

internal fun commuteContent(ui: CommuteUi, route: Route?, board: RouteBoard?, now: Long): CommuteWidgetContent {
    if (!ui.loaded) return CommuteWidgetContent.Loading()
    if (ui.routes.isEmpty()) return CommuteWidgetContent.NoRoute
    if (route == null || board == null) return CommuteWidgetContent.Loading(route ?: ui.routes.firstOrNull())
    val stale = board.stale || ui.boardAt == 0L || now - ui.boardAt > 15 * 60_000L
    val staleNote = if (!stale) "" else if (ui.boardAt > 0) t(R.string.commute_stale_since, clockOf(ui.boardAt)) else t(R.string.commute_widget_offline)
    if (route.schedule.mode == ScheduleMode.NEXT) bothWaysContent(ui, route, board, now, staleNote)?.let { return it }
    // Trips that already left are dropped here, at render time; countdowns are redrawn at each minute while they show.
    // By departure, so an alternative stands right after the trip it replaces, before the later trips.
    val rows = upcomingCommuteRows(commuteRows(board, limit = 64), now).sortedBy { it.departMs ?: Long.MAX_VALUE }.take(COMMUTE_LIST_ROWS)
    if (rows.isEmpty()) return noConnection(ui, route, staleNote, departed = commuteRows(board, limit = 64).isNotEmpty())
    val focus = boardFocus(board)
    // A pinned route says what is wrong with its connection; the rows show the pinned trip only.
    val pinNote = when (focus.kind) {
        FocusKind.MISSING -> t(R.string.commute_widget_pin_missing)
        FocusKind.UNUSABLE -> if (board.pinned?.status == PinStatus.GONE) t(R.string.commute_pin_gone_title) else t(R.string.commute_trip_cancelled)
        FocusKind.MOVED -> t(R.string.commute_pin_moved, focus.movedClock)
        else -> ""
    }
    val content = CommuteWidgetContent.Trips(route, board, rows, pinNote, staleNote, commuteTargetText(board.target), null, now = now)
    val leadId = content.lead?.tripId
    val shown = (listOfNotNull(focus.main) + board.trips + board.alternatives).firstOrNull { it.id == leadId } ?: focus.main
    return content.copy(shown = shown)
}

/** No trip to show. When the saved trips have all left, the note says how old they are even while that is under the stale limit. */
private fun noConnection(ui: CommuteUi, route: Route, staleNote: String, departed: Boolean): CommuteWidgetContent.NoConnection {
    val note = if (departed && staleNote.isBlank() && ui.boardAt > 0) t(R.string.commute_stale_since, clockOf(ui.boardAt)) else staleNote
    return CommuteWidgetContent.NoConnection(route, note, departed)
}

/**
 * A both-ways route: the next trips of each direction (up to three, so a tall widget fills), each row naming where it goes;
 * as many as fit, outbound first (one row: the outbound one). Null without a way back (an older server), so the plain list shows.
 */
private fun bothWaysContent(ui: CommuteUi, route: Route, board: RouteBoard, now: Long, staleNote: String): CommuteWidgetContent? {
    val sides = bothWaysRowSides(route, board, now, count = COMMUTE_PER_DIRECTION) ?: return null
    val rows = bothWaysRows(sides.first, sides.second, COMMUTE_MAX_ROWS)
    if (rows.isEmpty()) return noConnection(ui, route, staleNote, departed = board.trips.isNotEmpty() || board.back?.trips?.isNotEmpty() == true)
    val stale = staleNote.ifBlank { if (board.back?.stale == true) t(R.string.commute_widget_offline) else "" }
    // A tap on the header opens the route with both lists; a row opens its own trip.
    return CommuteWidgetContent.Trips(route, board, rows, "", stale, t(R.string.commute_schedule_next_summary), null, sides, now)
}

/** The three layouts with a list: compact rows from [COMMUTE_MEDIUM_WIDTH], wide rows from [COMMUTE_LARGE_WIDTH], wide rows with occupancy and arrival from [COMMUTE_XL_WIDTH]. */
private const val COMMUTE_MEDIUM_WIDTH = 180f
private const val COMMUTE_LARGE_WIDTH = 240f
private const val COMMUTE_XL_WIDTH = 300f
private const val COMMUTE_MAX_ROWS = 5
private const val COMMUTE_COMPACT_ROWS = 4
private const val COMMUTE_LIST_ROWS = 8
/** Trips per direction a both-ways widget may show. */
private const val COMMUTE_PER_DIRECTION = 3

/** How a list layout draws its rows. The medium one has a slim header bar and the next trip as its first row; the wide ones a hero card. */
internal enum class CommuteRowStyle(val width: Float, val span: WidgetSpan, val wide: Boolean, val arrival: Boolean, val occupancy: Boolean) {
    COMPACT(COMMUTE_MEDIUM_WIDTH, WidgetSpan.MEDIUM, false, false, false),
    WIDE(COMMUTE_LARGE_WIDTH, WidgetSpan.LARGE, true, false, false),
    FULL(COMMUTE_XL_WIDTH, WidgetSpan.LARGE, true, true, true),
}

/**
 * Dp height of the slim header bar: widget padding, bar padding (the medium bar 6+6, the large card 8+10), one line (route,
 * stale pill, switch), and in the medium bar a line for the stale note.
 */
private fun commuteBarDp(s: Float, style: CommuteRowStyle, stale: Boolean): Float =
    16f + (if (style == CommuteRowStyle.COMPACT) 12f else 18f) + maxOf(WidgetMetrics.line(13f, s), WidgetMetrics.line(11f, s) + 2f, 20f) +
        (if (stale && style == CommuteRowStyle.COMPACT) WidgetMetrics.line(11f, s) else 0f) + 2f

/** Dp height of the hero card (large): widget padding, card padding, route line, time line, detail line. */
private fun commuteHeroDp(s: Float): Float =
    16f + 18f + maxOf(WidgetMetrics.line(12f, s), 20f) + maxOf(WidgetMetrics.line(26f, s), WidgetMetrics.line(11f, s) + 4f) +
        maxOf(WidgetMetrics.line(12f, s), WidgetMetrics.line(11f, s) + 2f) + 2f

/** Dp height of an empty-state card: widget padding, card padding, kicker, title, body. */
private fun commuteCardDp(s: Float): Float = 16f + 18f + maxOf(WidgetMetrics.line(12f, s), 20f) + WidgetMetrics.line(17f, s) + 2f + WidgetMetrics.line(12f, s) + 2f

private fun commuteRowDp(s: Float): Float = 8f + WidgetMetrics.line(15f, s) + WidgetMetrics.line(11f, s) + 2f

private fun commuteHeadingDp(s: Float): Float = 10f + WidgetMetrics.line(11f, s) + 1f

/** "Testdorf" of "Testdorf, Dorfplatz": the place, for a short direction label. */
internal fun shortStopName(name: String): String = name.substringBefore(',').trim().ifBlank { name.trim() }

/** A line of the widget's list: a trip, or (large both-ways) the heading of a direction. */
internal sealed interface CommuteListItem {
    data class Heading(val text: String) : CommuteListItem
    data class Row(val row: CommuteRow) : CommuteListItem
}

/**
 * The list a layout draws for [space] trips. Large both-ways: the trips grouped under "To Schulstadt" and "Back to Testdorf"
 * (no arrow on each row). Otherwise the trips as they come.
 */
internal fun commuteListItems(trips: CommuteWidgetContent.Trips, style: CommuteRowStyle, space: Int): List<CommuteListItem> {
    val withHero = style != CommuteRowStyle.COMPACT && trips.sides == null
    val rows = trips.listRows(space, withHero)
    if (trips.sides == null || style == CommuteRowStyle.COMPACT) return rows.map { CommuteListItem.Row(it) }
    val out = rows.filter { !it.back }
    val back = rows.filter { it.back }
    val items = mutableListOf<CommuteListItem>()
    if (out.isNotEmpty()) { items += CommuteListItem.Heading(t(R.string.commute_widget_to, shortStopName(trips.route.to.name))); out.forEach { items += CommuteListItem.Row(it) } }
    if (back.isNotEmpty()) { items += CommuteListItem.Heading(t(R.string.commute_widget_back_to, shortStopName(trips.route.from.name))); back.forEach { items += CommuteListItem.Row(it) } }
    return items
}

/**
 * Every layout of the commute widget. Two small ones show the next trip only (one line of detail; a taller card). The medium
 * one has a slim header bar and one to four trip rows, the next trip first. The large ones a hero card for the next trip and
 * up to five rows; both ways a slim bar and the trips grouped by direction.
 */
internal fun commuteWidgetVariants(context: Context, widgetId: Int, content: CommuteWidgetContent, switchable: Boolean = false): List<WidgetVariant> {
    val s = WidgetMetrics.scale(context)
    val narrow = WidgetMetrics.width(110f, s)
    val small = 16f + WidgetMetrics.line(20f, s) + maxOf(WidgetMetrics.line(12f, s), WidgetMetrics.line(11f, s) + 2f) + 1f
    val tall = 16f + 18f + WidgetMetrics.line(12f, s) + WidgetMetrics.line(22f, s) + maxOf(WidgetMetrics.line(12f, s), WidgetMetrics.line(11f, s) + 2f) + 2f
    val variants = mutableListOf(
        WidgetVariant(SizeF(narrow, maxOf(64f, Math.ceil(small.toDouble()).toFloat())), 0) { commuteWidgetViews(context, widgetId, WidgetSpan.SMALL, content, CommuteRowStyle.COMPACT, 0) },
        WidgetVariant(SizeF(narrow, Math.ceil(tall.toDouble()).toFloat()), 0) { commuteWidgetViews(context, widgetId, WidgetSpan.SMALL, content, CommuteRowStyle.COMPACT, 0, tall = true) },
    )
    val trips = content as? CommuteWidgetContent.Trips
    if (trips == null) {
        variants += WidgetVariant(SizeF(WidgetMetrics.width(COMMUTE_MEDIUM_WIDTH, s), maxOf(Math.ceil(commuteCardDp(s).toDouble()).toFloat(), variants[1].min.height + 1f)), 0) {
            commuteWidgetViews(context, widgetId, WidgetSpan.MEDIUM, content, CommuteRowStyle.COMPACT, 0, switchable = switchable)
        }
        return variants
    }
    for (style in CommuteRowStyle.values()) {
        val hero = style != CommuteRowStyle.COMPACT && trips.sides == null
        val most = minOf(trips.listSize(hero), if (style == CommuteRowStyle.COMPACT) COMMUTE_COMPACT_ROWS else COMMUTE_MAX_ROWS)
        for (n in 1..most) {
            val items = commuteListItems(trips, style, n)
            val headings = items.count { it is CommuteListItem.Heading }
            val height = (if (hero) commuteHeroDp(s) else commuteBarDp(s, style, trips.stale.isNotBlank())) + 4f + n * commuteRowDp(s) + headings * commuteHeadingDp(s)
            // Always taller than the small card, so a wide box never falls back to it.
            variants += WidgetVariant(SizeF(WidgetMetrics.width(style.width, s), maxOf(Math.ceil(height.toDouble()).toFloat(), variants[1].min.height + 1f + n)), n) {
                commuteWidgetViews(context, widgetId, style.span, content, style, n, switchable = switchable)
            }
        }
        // A hero card alone (no row after it) still fits a short wide box.
        if (hero && most == 0) {
            variants += WidgetVariant(SizeF(WidgetMetrics.width(style.width, s), maxOf(Math.ceil(commuteHeroDp(s).toDouble()).toFloat(), variants[1].min.height + 1f)), 0) {
                commuteWidgetViews(context, widgetId, style.span, content, style, 0, switchable = switchable)
            }
        }
    }
    return variants
}

/** "in 7 min", "Now", or "Leave in 3 min" / "Leave now" for a last-lesson route; empty beyond the countdown horizon. */
internal fun commuteWhenText(row: CommuteRow, now: Long, leaveMs: Long? = null): String {
    if (leaveMs != null && leaveMs >= now - 60_000L && leaveMs - now <= ch.fasrv.fanotes.schulnetz.WIDGET_COUNTDOWN_MINUTES * 60_000L) {
        val minutes = minutesUntil(leaveMs, now)
        return if (minutes <= 0) t(R.string.commute_leave_now) else t(R.string.commute_leave_in, minutes)
    }
    val minutes = row.countdownMinutes(now) ?: return ""
    return if (minutes <= 0) t(R.string.commute_now) else t(R.string.commute_in_minutes, minutes)
}

/** The short countdown of a list row ("7 min", "Now"); empty beyond the horizon or for a trip that does not run. */
internal fun commuteRowWhenText(row: CommuteRow, now: Long): String {
    val minutes = row.countdownMinutes(now) ?: return ""
    return if (minutes <= 0) t(R.string.commute_now) else t(R.string.commute_in_minutes_short, minutes)
}

/** "instead of 07:05": the trip the lead replaces; empty when it replaces none. */
internal fun commuteInsteadText(trips: CommuteWidgetContent.Trips, row: CommuteRow): String =
    trips.replaced?.takeIf { row === trips.lead }?.let { t(R.string.commute_widget_instead, it.departClock) }.orEmpty()

private class Detail(private val context: Context) {
    val out = SpannableStringBuilder()
    fun add(text: String, color: Int? = null, bold: Boolean = color != null) {
        if (text.isBlank()) return
        if (out.isNotEmpty()) out.append(" · ")
        val start = out.length
        out.append(text)
        if (color != null) out.setSpan(ForegroundColorSpan(context.getColor(color)), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        if (bold) out.setSpan(StyleSpan(Typeface.BOLD), start, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
}

/**
 * The line under the lead trip's time: what it replaces or what is wrong (pin remark), when to leave, the delay in its
 * colour, how old the data is, then platform (amber when it changed), changes and arrival. An ellipsis cuts from the end,
 * so the urgent parts stay. [small] leaves out what the small layouts have no room for.
 */
private fun heroDetail(context: Context, trips: CommuteWidgetContent.Trips, row: CommuteRow, arrival: Boolean, leave: String, small: Boolean): CharSequence {
    val d = Detail(context)
    val bothWays = trips.sides != null
    d.add(commuteInsteadText(trips, row), R.color.widget_alert)
    if (!small) d.add(trips.pinNote, R.color.widget_warning)
    // A trip that does not run says so in the pill of the large card; the small layouts say it here.
    if (row.unusable() && small) d.add(commuteStatusText(row), R.color.widget_alert)
    d.add(leave, if (small) R.color.widget_accent else R.color.widget_on_accent_container)
    if (!row.unusable() && (row.delayClass != DelayClass.ON_TIME || !small)) d.add(commuteDelayText(row), delayTone(row).ink)
    d.add(trips.stale, R.color.widget_warning)
    if (small && bothWays) return d.out
    d.add(if (row.platform.isBlank()) "" else t(R.string.commute_platform_short, row.platform), if (row.platformChanged) R.color.widget_warning else null)
    if (!row.unusable()) d.add(commuteTransfersText(row.transfers))
    if (arrival && row.arriveClock.isNotBlank()) d.add(t(R.string.commute_arrive_short, row.arriveClock))
    return d.out
}

/** The commute widget for one layout. [rows] whole trip rows are drawn in the list of the medium and large layouts. */
internal fun commuteWidgetViews(
    context: Context,
    widgetId: Int,
    span: WidgetSpan,
    content: CommuteWidgetContent,
    style: CommuteRowStyle,
    rows: Int,
    tall: Boolean = false,
    switchable: Boolean = false,
): RemoteViews {
    val layout = when {
        span == WidgetSpan.SMALL && tall -> R.layout.widget_commute_small_tall
        span == WidgetSpan.SMALL -> R.layout.widget_commute_small
        span == WidgetSpan.MEDIUM -> R.layout.widget_commute_medium
        else -> R.layout.widget_commute_large
    }
    val views = RemoteViews(context.packageName, layout)
    val title: String
    val body: String
    var stale = ""
    when (content) {
        is CommuteWidgetContent.NoRoute -> { title = t(R.string.commute_widget_empty_title); body = t(R.string.commute_widget_empty_body) }
        is CommuteWidgetContent.Loading -> {
            title = content.route?.let(::routeTitle) ?: t(R.string.commute_widget_loading_title)
            body = t(R.string.commute_widget_loading_body)
        }
        is CommuteWidgetContent.NoConnection -> {
            title = routeTitle(content.route)
            body = t(if (content.departed) R.string.commute_widget_trips_left else R.string.commute_no_connection)
            stale = content.stale
        }
        is CommuteWidgetContent.Trips -> { title = routeTitle(content.route); body = ""; stale = content.stale }
    }
    val trips = content as? CommuteWidgetContent.Trips
    val small = span == WidgetSpan.SMALL
    // The small layouts and the large hero card show the lead trip (both ways: the first trip); the medium one only rows.
    val hero = when {
        trips == null -> null
        small -> trips.lead ?: trips.rows.firstOrNull()
        style != CommuteRowStyle.COMPACT -> trips.lead
        else -> null
    }
    val now = trips?.now ?: 0L
    val onCard = context.getColor(if (small && !tall) R.color.widget_text else R.color.widget_on_accent_container)
    var description: String
    if (hero != null && trips != null) {
        val unusable = hero.unusable()
        val whenText = if (unusable) "" else commuteWhenText(hero, now)
        val leaveMs = trips.leaveMs.takeIf { hero === trips.lead }
        val leave = if (unusable || leaveMs == null) "" else commuteWhenText(hero, now, leaveMs).takeIf { it != whenText }.orEmpty()
        views.setTextViewText(R.id.widget_dep, if (unusable) struck(hero.departClock) else hero.departClock)
        // The time itself carries the tone, so a delay shows even when the box is too narrow for its text.
        val tone = delayTone(hero)
        views.setTextColor(R.id.widget_dep, if (unusable) context.getColor(R.color.widget_muted) else if (tone == WidgetTone.SUCCESS || tone == WidgetTone.NEUTRAL) onCard else context.getColor(tone.ink))
        // The delay is spelled out in the detail line; this view only takes up the room between time and countdown.
        views.setTextViewText(R.id.widget_hero_delay, "")
        bindLineChip(context, views, R.id.widget_hero_line, hero.line, hero.lineBg, hero.lineFg)
        if (small) {
            // Under the time: the countdown (or why the trip does not run), what it replaces, when to leave, the delay, then where.
            val detail = SpannableStringBuilder()
            if (whenText.isNotBlank()) {
                detail.append(whenText)
                detail.setSpan(ForegroundColorSpan(context.getColor(if (tall) R.color.widget_on_accent_container else R.color.widget_accent)), 0, detail.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                detail.setSpan(StyleSpan(Typeface.BOLD), 0, detail.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
            val rest = heroDetail(context, trips, hero, arrival = false, leave = leave, small = true)
            if (rest.isNotEmpty()) { if (detail.isNotEmpty()) detail.append(" · "); detail.append(rest) }
            views.setTextViewText(R.id.widget_detail, detail)
            views.setTextColor(R.id.widget_detail, context.getColor(if (tall) R.color.widget_hero_muted else R.color.widget_muted))
            // A trip that does not run, or one that replaces it, needs that said more than its line badge in so little room.
            if (unusable || commuteInsteadText(trips, hero).isNotBlank()) views.setViewVisibility(R.id.widget_hero_line, View.GONE)
            if (tall) {
                views.setTextViewText(R.id.widget_kicker, title)
                views.setPill(context, R.id.widget_state, "", WidgetTone.WARNING)
                views.setViewVisibility(R.id.widget_when, View.GONE)
                views.setViewVisibility(R.id.widget_title, View.GONE)
            }
        } else {
            views.setTextViewText(R.id.widget_kicker, title)
            views.setViewVisibility(R.id.widget_title, View.GONE)
            views.setViewVisibility(R.id.widget_main, View.VISIBLE)
            views.setViewVisibility(R.id.widget_meta, View.VISIBLE)
            if (unusable) views.setPill(context, R.id.widget_when, commuteStatusText(hero), WidgetTone.DANGER)
            else {
                views.setTextOrGone(R.id.widget_when, whenText)
                views.setInt(R.id.widget_when, "setBackgroundResource", R.drawable.widget_pill_strong)
                views.setTextColor(R.id.widget_when, context.getColor(R.color.widget_on_strong))
            }
            views.setTextViewText(R.id.widget_detail, heroDetail(context, trips, hero, arrival = style.wide, leave = leave, small = false))
        }
        description = listOf(
            t(R.string.commute_widget_kicker), title, hero.departClock, commuteInsteadText(trips, hero), hero.line, commuteDelayText(hero), commuteStatusText(hero), whenText, leave,
            if (hero.platform.isBlank()) "" else t(R.string.commute_platform_short, hero.platform), commuteTransfersText(hero.transfers), trips.pinNote, stale,
        ).filter { it.isNotBlank() }.joinToString(", ")
    } else if (small && !tall) {
        // An empty state in a small box: the message in place of the time, the hint under it.
        views.setTextViewText(R.id.widget_dep, title)
        views.setTextViewTextSize(R.id.widget_dep, android.util.TypedValue.COMPLEX_UNIT_SP, 15f)
        views.setTextColor(R.id.widget_dep, context.getColor(R.color.widget_text))
        views.setViewVisibility(R.id.widget_hero_line, View.GONE)
        views.setTextViewText(R.id.widget_hero_delay, "")
        views.setTextViewText(R.id.widget_detail, listOf(body, stale).filter { it.isNotBlank() }.joinToString(" · "))
        views.setTextColor(R.id.widget_detail, context.getColor(R.color.widget_muted))
        description = "$title. $body"
    } else if (trips != null) {
        // The slim header bar: the route (and the switch) on one line, how old the data is under it; the trips are the rows.
        views.setTextViewText(R.id.widget_kicker, title)
        views.setTextOrGone(R.id.widget_note, if (style == CommuteRowStyle.COMPACT) stale else "")
        views.setViewVisibility(R.id.widget_title, View.GONE)
        views.setViewVisibility(R.id.widget_main, View.GONE)
        views.setViewVisibility(R.id.widget_meta, View.GONE)
        description = listOf(title, trips.target, stale).filter { it.isNotBlank() }.joinToString(". ")
    } else {
        // A card with a message: the empty states.
        val kicker = if (content is CommuteWidgetContent.NoConnection) title else t(R.string.commute_widget_kicker)
        val heading = if (content is CommuteWidgetContent.NoConnection) body else title
        val sub = if (content is CommuteWidgetContent.NoConnection) "" else body
        views.setTextViewText(R.id.widget_kicker, kicker)
        views.setTextOrGone(R.id.widget_title, heading)
        views.setViewVisibility(R.id.widget_main, View.GONE)
        views.setViewVisibility(R.id.widget_hero_line, View.GONE)
        views.setViewVisibility(R.id.widget_meta, if (sub.isBlank()) View.GONE else View.VISIBLE)
        views.setTextOrGone(R.id.widget_detail, sub)
        description = listOf(kicker, heading, sub, stale).filter { it.isNotBlank() }.joinToString(". ")
    }
    // The stale note is in the hero's detail line or under the medium bar; the large bar and the cards show it as a pill.
    val barNote = trips != null && hero == null && style == CommuteRowStyle.COMPACT && !small
    if (!small || tall) views.setPill(context, R.id.widget_state, if (hero != null || barNote) "" else stale, WidgetTone.WARNING)
    if (!small) {
        views.removeAllViews(R.id.widget_rows)
        val items = trips?.let { commuteListItems(it, style, rows) }.orEmpty()
        // A list fills the height (the rows share it); an empty state centres its card.
        views.setViewVisibility(R.id.widget_rows, if (trips == null) View.GONE else View.VISIBLE)
        var index = 0
        items.forEach { item ->
            when (item) {
                is CommuteListItem.Heading -> views.addView(R.id.widget_rows, RemoteViews(context.packageName, R.layout.widget_row_heading).apply { setTextViewText(R.id.row_heading, item.text) })
                is CommuteListItem.Row -> views.addView(R.id.widget_rows, commuteRowViews(context, item.row, style.wide, trips!!.route.id, style.arrival, style.occupancy, 200 + index++, now,
                    toward = if (trips.sides != null && style == CommuteRowStyle.COMPACT) shortStopName(item.row.toward) else "",
                    instead = commuteInsteadText(trips, item.row)))
            }
        }
        views.setViewVisibility(R.id.widget_switch, if (switchable && trips != null) View.VISIBLE else View.GONE)
        if (switchable && trips != null) {
            views.setContentDescription(R.id.widget_switch, t(R.string.commute_widget_switch_route))
            views.setOnClickPendingIntent(R.id.widget_switch, CommuteWidget.switchIntent(context, widgetId))
        }
    }
    views.setContentDescription(R.id.widget_header, description)
    views.setOnClickPendingIntent(R.id.widget_header, PendingIntent.getActivity(context, 11, commuteWidgetTarget(context, content), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
    return views
}

/**
 * Where a tap on the header goes: the trip to take (its detail falls back to the route's list when it is gone),
 * the route's list while waiting for its first board, and the commute screen when there is no route yet.
 */
internal fun commuteWidgetTarget(context: Context, content: CommuteWidgetContent): Intent = when (content) {
    is CommuteWidgetContent.Trips -> CommuteWidget.commuteOpenIntent(context, content.route.id, content.shown?.id.orEmpty(), content.shown?.plannedDeparture.orEmpty())
    is CommuteWidgetContent.NoConnection -> CommuteWidget.commuteOpenIntent(context, content.route.id, "", "")
    is CommuteWidgetContent.Loading -> content.route?.let { CommuteWidget.commuteOpenIntent(context, it.id, "", "") } ?: commuteListIntent(context)
    CommuteWidgetContent.NoRoute -> commuteListIntent(context)
}

/** Opens the commute screen with all routes. */
internal fun commuteListIntent(context: Context): Intent =
    CompanionAlerts.notifyIntent(context, linkedChange("widget-commute", "commute", "", "", ""))
