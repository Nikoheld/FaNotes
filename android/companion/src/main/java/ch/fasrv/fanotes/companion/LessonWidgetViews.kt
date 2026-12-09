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
import ch.fasrv.fanotes.schulnetz.LessonPhase
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.WidgetExam
import ch.fasrv.fanotes.schulnetz.WidgetRow
import ch.fasrv.fanotes.schulnetz.WidgetSpan
import ch.fasrv.fanotes.schulnetz.eventDate
import ch.fasrv.fanotes.schulnetz.isAddedLesson
import ch.fasrv.fanotes.schulnetz.isChangedLesson
import ch.fasrv.fanotes.schulnetz.isMovedLesson
import ch.fasrv.fanotes.schulnetz.lessonPhase
import ch.fasrv.fanotes.schulnetz.lessonTargetId
import ch.fasrv.fanotes.schulnetz.linkedChange
import ch.fasrv.fanotes.schulnetz.withFreePeriods
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.time.temporal.ChronoUnit
import java.util.Locale

/** What the "next lesson" widget has to say. Empty states are first-class so each gets a clear message and its own tap target. */
internal sealed interface LessonWidgetContent {
    /** No timetable on the phone at all: not signed in, or nothing read yet. */
    data object SignedOut : LessonWidgetContent
    /** A signed-in timetable whose coming weeks have not been read yet. */
    data object NotLoaded : LessonWidgetContent
    data class Holidays(val name: String, val until: LocalDate?) : LessonWidgetContent
    /** Nothing is left today and nothing is planned ahead. */
    data object NothingAhead : LessonWidgetContent
    data class Next(val row: WidgetRow) : LessonWidgetContent
}

/** What the widget says besides the lessons: whether the timetable is fresh, and the next exam. */
internal data class LessonExtras(
    /** The last read needed a new sign-in and nothing has been read since: the widget asks, calmly, in its footer. */
    val reauth: Boolean = false,
    /** "Updated Mon 07:12" when the timetable is more than a day old; empty when fresh. */
    val updated: String = "",
    /** The next exam after today, within two weeks. */
    val exam: WidgetExam? = null,
)

/** Picks the state from the cached snapshot and the rows the widget list shows. Pure, so tests can drive every state. */
internal fun lessonWidgetContent(snapshot: SchulnetzSnapshot?, rows: List<WidgetRow>, today: LocalDate): LessonWidgetContent {
    if (snapshot == null) return LessonWidgetContent.SignedOut
    val next = rows.firstOrNull { !it.heading && !it.cancelled && !it.free }
    if (next != null && next.day == today) return LessonWidgetContent.Next(next)
    val vacation = snapshot.vacations.firstOrNull { v ->
        val start = eventDate(v.start) ?: return@firstOrNull false
        val end = eventDate(v.end) ?: start
        !today.isBefore(start) && !today.isAfter(end)
    }
    if (vacation != null) return LessonWidgetContent.Holidays(vacation.name, eventDate(vacation.end))
    if (next != null) return LessonWidgetContent.Next(next)
    return if (ch.fasrv.fanotes.schulnetz.upcomingTimetableUnread(snapshot, today)) LessonWidgetContent.NotLoaded else LessonWidgetContent.NothingAhead
}

/** State label of a lesson row or hero: cancelled, exam, substitution, moved, added or changed. Null for a plain lesson. */
internal fun lessonState(row: WidgetRow): Pair<String, WidgetTone>? = when {
    row.free -> null
    row.cancelled -> t(R.string.cancelled) to WidgetTone.DANGER
    row.exam -> t(R.string.exam) to WidgetTone.ACCENT
    row.substitution -> t(R.string.substitution) to WidgetTone.WARNING
    row.event?.isMovedLesson() == true -> t(R.string.lesson_moved) to WidgetTone.WARNING
    row.event?.isAddedLesson() == true -> t(R.string.lesson_added) to WidgetTone.ACCENT
    row.event?.isChangedLesson() == true -> t(R.string.lesson_changed) to WidgetTone.WARNING
    else -> null
}

private fun dayLabel(day: LocalDate, today: LocalDate): String =
    if (day == today.plusDays(1)) t(R.string.tomorrow) else day.dayOfWeek.getDisplayName(TextStyle.FULL, Locale.getDefault())

/**
 * The countdown of the shown lesson as a short text: "in 12 min", "Starts now", "20 min left"; empty when it is further
 * away than the countdown horizon (the clock time then says when) or on another day.
 */
internal fun lessonWhenText(row: WidgetRow, now: Instant): String {
    if (row.nextDay) return ""
    return when (val phase = lessonPhase(row.startsAt, row.endsAt, now)) {
        is LessonPhase.StartsIn -> if (phase.minutes <= 0) t(R.string.widget_starts_now) else t(R.string.commute_in_minutes, phase.minutes)
        is LessonPhase.Running -> t(R.string.widget_ends_in, phase.minutesLeft)
        LessonPhase.Later -> ""
    }
}

/** The kicker over the lesson: "Now" while it runs, the day when it is not today, else "Next lesson". */
internal fun lessonKicker(row: WidgetRow, today: LocalDate, now: Instant): String = when {
    row.nextDay -> dayLabel(row.day, today)
    lessonPhase(row.startsAt, row.endsAt, now) is LessonPhase.Running -> t(R.string.widget_now)
    else -> t(R.string.widget_kicker)
}

/** The footer line and its tone: a calm sign-in request, else how old the timetable is, else the next exam. Null when there is nothing to say. */
internal fun lessonFooter(extras: LessonExtras, today: LocalDate): Pair<String, Int>? = when {
    extras.reauth -> t(R.string.sign_in_again_to_refresh) to R.color.widget_warning
    extras.updated.isNotBlank() -> t(R.string.widget_updated_at, extras.updated) to R.color.widget_muted
    extras.exam != null -> {
        val days = ChronoUnit.DAYS.between(today, extras.exam.day).toInt()
        (if (days <= 1) t(R.string.widget_exam_tomorrow, extras.exam.title) else tp(R.plurals.widget_exam_in_days, days, days, extras.exam.title)) to R.color.widget_accent
    }
    else -> null
}

/** Rows the lesson widget lists under the header: the lessons after the shown one (all of them for holidays), none for the other states. */
internal fun lessonListRows(content: LessonWidgetContent, rows: List<WidgetRow>): List<WidgetRow> {
    val timeline = withFreePeriods(rows)
    val list = when (content) {
        is LessonWidgetContent.Next -> timeline.dropWhile { it !== content.row }.drop(1)
        is LessonWidgetContent.Holidays -> timeline
        else -> emptyList()
    }
    // A day heading or a free period is never the last thing shown, and a list never starts with a free period.
    return list.dropWhile { it.free }.dropLastWhile { it.heading || it.free }
}

private const val LESSON_MAX_ROWS = 6
private const val LESSON_MEDIUM_WIDTH = 180f
private const val LESSON_LARGE_WIDTH = 250f

/** Heights in dp of the pieces of the lesson widget, at font scale [s]. Each is the worst case of its layout, with a little slack. */
private fun lessonHeaderDp(span: WidgetSpan, s: Float, progress: Boolean, footer: Boolean): Float {
    val title = if (span == WidgetSpan.LARGE) 20f else 18f
    // widget padding 8+8, hero padding 10+10, kicker row (the pills are the taller part), title, detail, progress, footer
    return 16f + 16f + maxOf(WidgetMetrics.line(12f, s), WidgetMetrics.line(11f, s) + 4f) + WidgetMetrics.line(title, s) + 2f +
        WidgetMetrics.line(13f, s) + (if (progress) 12f else 0f) + (if (footer) 4f + WidgetMetrics.line(12f, s) else 0f) + 2f
}

private fun lessonRowDp(row: WidgetRow, s: Float): Float =
    if (row.heading) 10f + WidgetMetrics.line(11f, s) + 1f else 6f + maxOf(WidgetMetrics.line(14f, s), 16f) + 1f

/**
 * Every layout of the lesson widget: two small ones (one line of detail; a taller card with the countdown), then the
 * medium and large ones with zero to [LESSON_MAX_ROWS] whole rows of the day's timeline. Each box height is header plus those rows.
 */
internal fun lessonWidgetVariants(
    context: Context,
    widgetId: Int,
    content: LessonWidgetContent,
    rows: List<WidgetRow>,
    today: LocalDate,
    now: Instant = Instant.now(),
    extras: LessonExtras = LessonExtras(),
): List<WidgetVariant> {
    val s = WidgetMetrics.scale(context)
    val list = lessonListRows(content, rows)
    val running = (content as? LessonWidgetContent.Next)?.let { !it.row.nextDay && lessonPhase(it.row.startsAt, it.row.endsAt, now) is LessonPhase.Running } == true
    val footer = lessonFooter(extras, today) != null
    val smallHeight = 12f + WidgetMetrics.line(15f, s) + WidgetMetrics.line(12f, s) + 1f
    val tallHeight = 32f + WidgetMetrics.line(12f, s) + WidgetMetrics.line(17f, s) + WidgetMetrics.line(12f, s) + (if (running) 10f else 0f) + 2f
    val variants = mutableListOf(
        WidgetVariant(SizeF(WidgetMetrics.width(110f, s), maxOf(56f, Math.ceil(smallHeight.toDouble()).toFloat())), 0) { lessonWidgetViews(context, widgetId, WidgetSpan.SMALL, content, emptyList(), today, now, extras, tall = false) },
        WidgetVariant(SizeF(WidgetMetrics.width(110f, s), Math.ceil(tallHeight.toDouble()).toFloat()), 0) { lessonWidgetViews(context, widgetId, WidgetSpan.SMALL, content, emptyList(), today, now, extras, tall = true) },
    )
    for ((span, width) in listOf(WidgetSpan.MEDIUM to LESSON_MEDIUM_WIDTH, WidgetSpan.LARGE to LESSON_LARGE_WIDTH)) {
        var height = lessonHeaderDp(span, s, running, footer)
        for (n in 0..minOf(list.size, LESSON_MAX_ROWS)) {
            if (n > 0) height += lessonRowDp(list[n - 1], s) + if (n == 1) 4f else 0f
            if (n == 0 && span == WidgetSpan.LARGE) continue
            if (n > 0 && (list[n - 1].heading || list[n - 1].free)) continue
            val shown = list.take(n)
            // Always taller than the small card, so a wide box never falls back to it.
            variants += WidgetVariant(SizeF(WidgetMetrics.width(width, s), maxOf(Math.ceil(height.toDouble()).toFloat(), variants[1].min.height + 1f + n)), n) {
                lessonWidgetViews(context, widgetId, span, content, shown, today, now, extras)
            }
        }
    }
    return variants
}

/** "Room 201 · 08:00–08:45 · MÜL": where first, then when and who; blanks dropped. */
private fun lessonDetail(row: WidgetRow, teacher: Boolean): String =
    listOf(row.room.takeIf { it.isNotBlank() }?.let { t(R.string.room_named, it) }.orEmpty(), row.clock, if (teacher) row.teacher else "")
        .filter { it.isNotBlank() }.joinToString(" · ")

private fun SpannableStringBuilder.appendTone(text: String, color: Int, bold: Boolean = true): SpannableStringBuilder {
    if (text.isBlank()) return this
    if (isNotEmpty()) append(" · ")
    val start = length
    append(text)
    setSpan(ForegroundColorSpan(color), start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    if (bold) setSpan(StyleSpan(Typeface.BOLD), start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    return this
}

/** The widget for one layout. [shown] are the following lessons drawn as whole rows below the header. */
internal fun lessonWidgetViews(
    context: Context,
    widgetId: Int,
    span: WidgetSpan,
    content: LessonWidgetContent,
    shown: List<WidgetRow>,
    today: LocalDate,
    now: Instant = Instant.now(),
    extras: LessonExtras = LessonExtras(),
    tall: Boolean = false,
): RemoteViews {
    val layout = when {
        span == WidgetSpan.SMALL && tall -> R.layout.widget_next_lesson_small_tall
        span == WidgetSpan.SMALL -> R.layout.widget_next_lesson_small
        span == WidgetSpan.MEDIUM -> R.layout.widget_next_lesson_medium
        else -> R.layout.widget_next_lesson_large
    }
    val views = RemoteViews(context.packageName, layout)
    var kicker = t(R.string.widget_kicker)
    var title: String
    var detail = ""
    var whenText = ""
    var state: Pair<String, WidgetTone>? = null
    var progress = -1
    var row: WidgetRow? = null
    when (content) {
        is LessonWidgetContent.Next -> {
            val next = content.row
            row = next
            title = next.title
            detail = lessonDetail(next, teacher = span != WidgetSpan.SMALL)
            state = lessonState(next)
            kicker = lessonKicker(next, today, now)
            whenText = lessonWhenText(next, now)
            if (!next.nextDay) (lessonPhase(next.startsAt, next.endsAt, now) as? LessonPhase.Running)?.let { progress = it.progress }
        }
        LessonWidgetContent.SignedOut -> { title = t(R.string.phrase_not_signed_in_short); detail = t(R.string.widget_signed_out_body) }
        LessonWidgetContent.NotLoaded -> { title = t(R.string.timetable_not_loaded); detail = t(R.string.widget_open_to_load) }
        is LessonWidgetContent.Holidays -> {
            kicker = t(R.string.holidays)
            title = content.name.ifBlank { t(R.string.holidays) }
            detail = content.until?.let { t(R.string.widget_holidays_until, it.format(DateTimeFormatter.ofPattern("EEE d MMM", Locale.getDefault()))) }.orEmpty()
        }
        LessonWidgetContent.NothingAhead -> { title = t(R.string.widget_no_lessons_today); detail = t(R.string.widget_nothing_ahead) }
    }
    val footer = if (span == WidgetSpan.SMALL) null else lessonFooter(extras, today)
    val description = listOf(kicker, whenText, title, detail, state?.first.orEmpty(), footer?.first.orEmpty()).filter { it.isNotBlank() }.joinToString(", ")
    views.setTextViewText(R.id.widget_title, title)
    if (span == WidgetSpan.SMALL && !tall) {
        // One line under the title: the state in its tone, the countdown in the accent, then room and time; an ellipsis cuts the time first.
        val line = SpannableStringBuilder()
        state?.let { line.appendTone(it.first, context.getColor(it.second.ink)) }
        line.appendTone(whenText.ifBlank { if (row?.nextDay == true) kicker else "" }, context.getColor(R.color.widget_accent))
        if (row != null) {
            listOf(row.room.takeIf { it.isNotBlank() }?.let { t(R.string.room_named, it) }.orEmpty(), if (whenText.isBlank()) row.clock.substringBefore('–') else "")
                .filter { it.isNotBlank() }.forEach { line.appendTone(it, context.getColor(R.color.widget_muted), bold = false) }
        } else line.append(detail)
        views.setTextOrGone(R.id.widget_detail, line)
    } else if (span == WidgetSpan.SMALL) {
        val top = SpannableStringBuilder().appendTone(whenText.ifBlank { kicker }, context.getColor(R.color.widget_on_accent_container))
        state?.let { top.appendTone(it.first, context.getColor(it.second.ink)) }
        views.setTextViewText(R.id.widget_kicker, top)
        views.setTextOrGone(R.id.widget_detail, if (row != null) lessonDetail(row, teacher = false) else detail)
        bindProgress(views, progress)
    } else {
        views.setTextViewText(R.id.widget_kicker, kicker)
        // What changed leads the detail line in its tone ("Substitution · Room B 2.14 · 08:55–09:40 · KEL"); the kicker row keeps the countdown.
        val line = SpannableStringBuilder()
        state?.let { line.appendTone(it.first, context.getColor(if (it.second == WidgetTone.ACCENT) R.color.widget_on_accent_container else it.second.ink)) }
        if (detail.isNotBlank()) { if (line.isNotEmpty()) line.append(" · "); line.append(detail) }
        views.setTextOrGone(R.id.widget_detail, line)
        views.setViewVisibility(R.id.widget_state, View.GONE)
        views.setTextOrGone(R.id.widget_when, whenText)
        bindProgress(views, progress)
        views.removeAllViews(R.id.widget_rows)
        // Always there (empty when no row fits), so the card stays on top and the footer at the bottom.
        views.setViewVisibility(R.id.widget_rows, View.VISIBLE)
        shown.forEachIndexed { index, item ->
            views.addView(R.id.widget_rows, if (item.heading) lessonHeadingViews(context, item, today) else lessonRowViews(context, item, span == WidgetSpan.LARGE, 100 + index))
        }
        views.setTextOrGone(R.id.widget_footer, footer?.first.orEmpty())
        if (footer != null) {
            views.setTextColor(R.id.widget_footer, context.getColor(footer.second))
            views.setOnClickPendingIntent(R.id.widget_footer, PendingIntent.getActivity(context, 3, lessonFooterTarget(context, extras, today), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        }
    }
    views.setContentDescription(R.id.widget_header, description)
    views.setOnClickPendingIntent(R.id.widget_header, PendingIntent.getActivity(context, 1, lessonWidgetTarget(context, content, today), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
    // Anywhere else on the widget opens today's timetable.
    views.setOnClickPendingIntent(android.R.id.background, PendingIntent.getActivity(context, 2, timetableIntent(context, today), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
    return views
}

private fun bindProgress(views: RemoteViews, progress: Int) {
    views.setViewVisibility(R.id.widget_progress, if (progress < 0) View.GONE else View.VISIBLE)
    if (progress >= 0) views.setProgressBar(R.id.widget_progress, 100, progress, false)
}

/** Where a tap on the header goes: the lesson itself, the timetable when there is nothing to show, the app (and its sign-in) when signed out. */
internal fun lessonWidgetTarget(context: Context, content: LessonWidgetContent, today: LocalDate): Intent = when (content) {
    is LessonWidgetContent.Next -> content.row.event?.let {
        CompanionAlerts.notifyIntent(context, linkedChange("widget-next", "timetable", "", "", lessonTargetId(it), date = ch.fasrv.fanotes.schulnetz.eventDay(it)))
    } ?: Intent(context, MainActivity::class.java)
    LessonWidgetContent.SignedOut -> Intent(context, MainActivity::class.java)
    else -> timetableIntent(context, today)
}

/** Today's timetable. */
internal fun timetableIntent(context: Context, today: LocalDate): Intent =
    CompanionAlerts.notifyIntent(context, linkedChange("widget-empty", "timetable", "", "", "", date = today.toString()))

/** The footer opens the app (its sign-in) when it asks for one, else the exam it names, else today's timetable. */
internal fun lessonFooterTarget(context: Context, extras: LessonExtras, today: LocalDate): Intent = when {
    extras.reauth -> Intent(context, MainActivity::class.java)
    extras.updated.isBlank() && extras.exam != null -> CompanionAlerts.notifyIntent(context,
        linkedChange("widget-exam", "timetable", "", "", lessonTargetId(extras.exam.event), date = extras.exam.day.toString()))
    else -> timetableIntent(context, today)
}

/** One line of the timeline: start time, a mark in the state's colour, the subject (struck when cancelled), and room or state. A free period reads "Free until 13:30". */
internal fun lessonRowViews(context: Context, row: WidgetRow, wide: Boolean = false, requestCode: Int = 100): RemoteViews {
    val views = RemoteViews(context.packageName, if (wide) R.layout.widget_row_lesson_wide else R.layout.widget_row_lesson)
    val muted = context.getColor(R.color.widget_muted)
    val parts = row.clock.split('–', '-').map { it.trim() }.filter { it.isNotBlank() }
    views.setTextViewText(R.id.row_time, parts.firstOrNull() ?: "–")
    val state = lessonState(row)
    if (row.free) {
        views.setTextViewText(R.id.row_title, t(R.string.widget_free_until, parts.getOrNull(1).orEmpty()))
        views.setTextColor(R.id.row_title, muted)
        views.setTextColor(R.id.row_time, muted)
        val minutes = if (row.startsAt != null && row.endsAt != null) ChronoUnit.MINUTES.between(row.startsAt, row.endsAt).toInt() else 0
        views.setTextOrGone(R.id.row_detail, if (minutes > 0) t(R.string.commute_duration_minutes, minutes) else "")
        views.setInt(R.id.row_bar, "setColorFilter", context.getColor(R.color.widget_outline))
        views.setContentDescription(R.id.row_root, t(R.string.widget_free_until, parts.getOrNull(1).orEmpty()))
        return views
    }
    views.setTextViewText(R.id.row_title, if (row.cancelled) struck(row.title) else row.title)
    views.setTextColor(R.id.row_title, context.getColor(if (row.cancelled) R.color.widget_muted else R.color.widget_text))
    views.setTextColor(R.id.row_time, context.getColor(if (row.cancelled) R.color.widget_muted else R.color.widget_text))
    views.setInt(R.id.row_bar, "setColorFilter", context.getColor(state?.second?.ink?.takeIf { state.second != WidgetTone.NEUTRAL } ?: R.color.widget_accent))
    // Wide: state and room. Narrow: the room in the state's colour (the mark and the struck subject say the rest), the state when there is no room.
    val detail = SpannableStringBuilder()
    if (wide || row.room.isBlank()) state?.let { detail.appendTone(it.first, context.getColor(it.second.ink)) }
    if (row.room.isNotBlank()) detail.appendTone(row.room, if (!wide && state != null) context.getColor(state.second.ink) else muted, bold = !wide && state != null)
    views.setTextOrGone(R.id.row_detail, detail)
    views.setContentDescription(R.id.row_root, listOf(row.clock, row.title, state?.first.orEmpty(), row.room.takeIf { it.isNotBlank() }?.let { t(R.string.room_named, it) }.orEmpty(), row.teacher)
        .filter { it.isNotBlank() }.joinToString(", "))
    val event = row.event
    val target = if (event == null) Intent(context, MainActivity::class.java) else CompanionAlerts.notifyIntent(context,
        linkedChange("widget-row", "timetable", "", "", lessonTargetId(event), date = ch.fasrv.fanotes.schulnetz.eventDay(event)))
    // One request code per row: intents that differ only in their extras would otherwise share a PendingIntent.
    views.setOnClickPendingIntent(R.id.row_root, PendingIntent.getActivity(context, requestCode, target, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
    return views
}

/** The day heading between today's lessons and the next school day's. */
internal fun lessonHeadingViews(context: Context, row: WidgetRow, today: LocalDate): RemoteViews {
    val views = RemoteViews(context.packageName, R.layout.widget_row_heading)
    views.setTextViewText(R.id.row_heading, dayLabel(row.day, today))
    return views
}
