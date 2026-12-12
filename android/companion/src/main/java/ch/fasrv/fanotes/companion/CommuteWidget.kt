package ch.fasrv.fanotes.companion

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.text.SpannableString
import android.text.SpannableStringBuilder
import android.text.style.ForegroundColorSpan
import android.text.Spanned
import android.text.style.StrikethroughSpan
import android.view.View
import android.widget.RemoteViews
import ch.fasrv.fanotes.commute.*
import ch.fasrv.fanotes.schulnetz.linkedChange
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.util.concurrent.Executors

/**
 * Home-screen widget "Pendeln": the next trip of the route that matters now (or of the route the widget was switched
 * to) as a hero card with a minute countdown, then the following trips as the rows that fit. It reads the files
 * CommuteStore keeps, so drawing never waits for the network. Trips that already left are dropped when drawing.
 *
 * One non-waking alarm ([scheduleRefresh], see WidgetSchedule.kt) is always set while routes exist: at the next minute
 * flip while a countdown shows, when a trip leaves or enters the countdown horizon, when a due fetch may happen, and at
 * the latest half an hour ahead. Non-waking, it fires only while the phone is awake, and at once when the screen comes on
 * after it came due. On each tick the widget asks the server itself when the saved trips ran out or are old shortly
 * before a departure ([commuteRefreshPlan]): only with the screen on and a network, never at night, at most every five
 * minutes, backing off to an hour while answers fail or bring nothing new. Fresh data also arrives with the app's own
 * refresh and the commute push. All work runs off the main thread.
 */
class CommuteWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val app = context.applicationContext
        async { tick(app, manager, ids) }
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, newOptions: Bundle) {
        async { render(context, manager, intArrayOf(id)) }
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == ACTION_SWITCH) {
            val app = context.applicationContext
            val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
            if (id != AppWidgetManager.INVALID_APPWIDGET_ID) async {
                val ui = loadCache(app)
                val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                prefs.edit().putString(routeKey(id), nextRouteChoice(ui.routes.map { it.id }, prefs.getString(routeKey(id), "").orEmpty())).commit()
                render(app, AppWidgetManager.getInstance(app), intArrayOf(id))
            }
        } else if (intent.action == ACTION_TICK) {
            val app = context.applicationContext
            val manager = AppWidgetManager.getInstance(app)
            val ids = manager.getAppWidgetIds(ComponentName(app, CommuteWidget::class.java))
            if (ids.isNotEmpty()) async { tick(app, manager, ids) }
            else scheduleRefresh(app, null)
        } else super.onReceive(context, intent)
    }

    override fun onDisabled(context: Context) {
        context.getSystemService(AlarmManager::class.java)?.cancel(tickIntent(context))
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        val edit = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        appWidgetIds.forEach { edit.remove(routeKey(it)) }
        edit.apply()
    }

    private fun async(block: () -> Unit) {
        val pending = goAsync()
        worker.execute { try { block() } finally { pending.finish() } }
    }

    companion object {
        private const val ACTION_TICK = "ch.fasrv.fanotes.companion.COMMUTE_WIDGET_TICK"
        private const val ACTION_SWITCH = "ch.fasrv.fanotes.companion.COMMUTE_WIDGET_SWITCH"
        /** Per placed widget: the route it shows; empty or missing follows the route that matters now. */
        private const val PREFS = "commute-widget"
        private fun routeKey(id: Int) = "route-$id"

        /** The broadcast the switch button sends: the widget [id] steps to its next route. */
        internal fun switchIntent(context: Context, id: Int): PendingIntent =
            PendingIntent.getBroadcast(context, 1_000 + id, Intent(context, CommuteWidget::class.java).setAction(ACTION_SWITCH).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

        private fun tickIntent(context: Context): PendingIntent =
            PendingIntent.getBroadcast(context, 8, Intent(context, CommuteWidget::class.java).setAction(ACTION_TICK), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

        /** The one non-waking alarm at [atMs], never late ([scheduleWidgetAlarm]); null cancels it. */
        internal fun scheduleRefresh(context: Context, atMs: Long?) = scheduleWidgetAlarm(context, tickIntent(context), atMs)

        private const val FETCH_AT = "fetch-at"
        private const val FETCH_FAILURES = "fetch-failures"

        internal fun fetchState(context: Context): CommuteFetchState {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            return CommuteFetchState(prefs.getLong(FETCH_AT, 0L), prefs.getInt(FETCH_FAILURES, 0))
        }

        private fun saveFetchState(context: Context, state: CommuteFetchState) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong(FETCH_AT, state.lastAttemptAt).putInt(FETCH_FAILURES, state.failures).commit()
        }

        private fun demo(context: Context): Boolean =
            context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).getBoolean(CompanionGraph.DEMO_PREF, false)

        private val worker = Executors.newSingleThreadExecutor { runnable -> Thread(runnable, "commute-widget").apply { isDaemon = true } }

        /** Redraws every placed widget from the saved answers. Cheap when none is placed. Callable from any thread. */
        fun update(context: Context) {
            val app = context.applicationContext
            val manager = AppWidgetManager.getInstance(app)
            val ids = manager.getAppWidgetIds(ComponentName(app, CommuteWidget::class.java))
            if (ids.isEmpty()) return
            worker.execute { runCatching { render(app, manager, ids) } }
        }

        /**
         * A tick (the alarm, or the system's periodic update): draw from the saved answers, then, when the plan says so,
         * ask the server and draw again. Runs on the widget thread.
         */
        private fun tick(context: Context, manager: AppWidgetManager, ids: IntArray) {
            if (render(context, manager, ids).fetch) {
                fetch(context, manager)
                render(context, manager, ids)
            }
        }

        /** One board request through the app's store (the same path as the app, with its timeout), and the backoff after it. */
        private fun fetch(context: Context, manager: AppWidgetManager) {
            val before = fetchState(context)
            val now = System.currentTimeMillis()
            // Noted first: a tick that comes while this one waits for the network does not ask again.
            saveFetchState(context, before.copy(lastAttemptAt = now))
            val app = context.applicationContext as? CompanionApplication
            val ok = app != null && runCatching {
                runBlocking {
                    withTimeoutOrNull(10_000) {
                        app.graph.awaitBoot()
                        app.graph.commute.loadCache()
                        app.graph.commute.refresh(maxAgeSeconds = 60)
                    }
                }
            }.getOrNull() == true
            val ui = loadCache(context)
            val exhausted = commuteWidgetFacts(ui, contentsFor(context, manager, ui, System.currentTimeMillis())).exhausted
            saveFetchState(context, commuteFetchStateAfter(before, now, ok, exhausted))
        }

        /** The content of every placed widget. */
        private fun contentsFor(context: Context, manager: AppWidgetManager, ui: CommuteUi, now: Long, ids: IntArray? = null): List<CommuteWidgetContent> {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val placed = manager.getAppWidgetIds(ComponentName(context, CommuteWidget::class.java))
            val all = if (placed.isEmpty()) ids ?: placed else placed
            return all.map { widgetContent(ui, prefs.getString(routeKey(it), "").orEmpty(), now) }
        }

        internal fun loadCache(context: Context): CommuteUi =
            CommuteStore.readCache(File(context.filesDir, "commute"))

        /** Draws [ids] from the saved answers and sets the next tick. Returns the refresh plan (the caller of a tick may fetch). */
        internal fun render(context: Context, manager: AppWidgetManager, ids: IntArray): CommuteRefreshPlan {
            val ui = loadCache(context)
            val now = System.currentTimeMillis()
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val switchable = ui.routes.size > 1
            ids.forEach { id ->
                val content = widgetContent(ui, prefs.getString(routeKey(id), "").orEmpty(), now)
                val (width, height) = sizeDp(context, manager, id)
                manager.updateAppWidget(id, responsiveViews(commuteWidgetVariants(context, id, content, switchable), width, height))
            }
            // One alarm for all placed widgets: the soonest moment any of them changes or may fetch.
            val contents = contentsFor(context, manager, ui, now, ids)
            val facts = commuteWidgetFacts(ui, contents)
            val plan = if (demo(context)) CommuteRefreshPlan(false, null)
                else commuteRefreshPlan(facts, fetchState(context), now, screenInteractive(context), networkOnline(context))
            val contentTick = contents.mapNotNull { (it as? CommuteWidgetContent.Trips)?.tickAt(now) }.minOrNull()
            scheduleRefresh(context, commuteAlarmAt(contentTick, plan, facts.routes && contents.isNotEmpty(), now))
            return plan
        }

        /** The content of one widget: its chosen route, or (auto, or a route that no longer exists) the route that matters now. */
        internal fun widgetContent(ui: CommuteUi, choice: String, now: Long): CommuteWidgetContent {
            val chosen = ui.routes.firstOrNull { it.id == choice }
            val board = if (chosen != null) ui.board(chosen.id) else ui.relevant(now)
            val route = chosen ?: ui.routes.firstOrNull { it.id == board?.routeId }
            return commuteContent(ui, route, board, now)
        }

        /** Width and height in dp the launcher last reported (portrait uses the narrow width and the tall height); a roomy default before that. */
        internal fun sizeDp(context: Context, manager: AppWidgetManager, id: Int): Pair<Int, Int> {
            val options = runCatching { manager.getAppWidgetOptions(id) }.getOrNull() ?: return 250 to 140
            val portrait = context.resources.configuration.orientation != android.content.res.Configuration.ORIENTATION_LANDSCAPE
            return ch.fasrv.fanotes.schulnetz.widgetSizeDp(
                options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0), options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, 0),
                options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 0), options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0), portrait)
        }

        /** Opens [tripId] of [routeId] in the app; with a blank trip it opens the route's connection list. */
        internal fun commuteOpenIntent(context: Context, routeId: String, tripId: String, plannedDeparture: String): Intent {
            val ids = if (tripId.isBlank() || plannedDeparture.isBlank()) listOf(routeId) else commuteTripLinkIds(CommuteTripRef(routeId, tripId, plannedDeparture))
            val change = linkedChange("widget-commute", "commute", "", "", routeId).copy(targetIds = ids)
            return CompanionAlerts.notifyIntent(context, change)
        }
    }
}

/**
 * What the placed widgets show, for the refresh decision: a widget without a board, without a connection, or with fewer than
 * two usable trips ahead (a pinned route: none; both ways: in either direction) has run out; the lead is the soonest usable
 * departure still ahead.
 */
internal fun commuteWidgetFacts(ui: CommuteUi, contents: List<CommuteWidgetContent>): CommuteWidgetFacts {
    var exhausted = false
    var lead: Long? = null
    for (content in contents) when (content) {
        is CommuteWidgetContent.Loading -> if (ui.routes.isNotEmpty()) exhausted = true
        CommuteWidgetContent.NoRoute -> Unit
        is CommuteWidgetContent.NoConnection -> exhausted = true
        is CommuteWidgetContent.Trips -> {
            val now = content.now
            fun usable(rows: List<CommuteRow>) = rows.filter { !it.unusable() && (it.departMs ?: Long.MAX_VALUE) > now }
            val wanted = if (content.board.pinned != null) 1 else 2
            val sides = content.sides
            if (sides != null) { if (usable(sides.first).size < wanted || usable(sides.second).size < wanted) exhausted = true }
            else if (usable(content.rows).size < wanted) exhausted = true
            val ahead = usable(sides?.let { it.first + it.second } ?: content.rows).mapNotNull { it.departMs }.minOrNull()
            if (ahead != null) lead = minOf(lead ?: ahead, ahead)
        }
    }
    return CommuteWidgetFacts(ui.routes.isNotEmpty(), ui.boardAt, exhausted, lead)
}

/** The route choice after [current] when the switch is tapped: auto (empty), then each route in order, then auto again. */
internal fun nextRouteChoice(routeIds: List<String>, current: String): String {
    val order = listOf("") + routeIds
    val at = order.indexOf(current).coerceAtLeast(0)
    return order[(at + 1) % order.size]
}

internal fun struck(text: String): CharSequence =
    SpannableString(text).also { it.setSpan(StrikethroughSpan(), 0, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }

/** Ink of the delay text: on time green, small delays muted, larger ones amber and red. */
internal fun delayTone(row: CommuteRow): WidgetTone = when (row.delayClass) {
    DelayClass.ON_TIME -> WidgetTone.SUCCESS
    DelayClass.MINOR -> WidgetTone.NEUTRAL
    DelayClass.MODERATE -> WidgetTone.WARNING
    DelayClass.MAJOR, DelayClass.CANCELLED -> WidgetTone.DANGER
}

internal fun CommuteRow.unusable(): Boolean = status == TripStatus.CANCELLED || status == TripStatus.BROKEN

/** The delay or "on time" text of a row, empty for a trip that does not run. */
internal fun commuteDelayText(row: CommuteRow): String =
    if (row.unusable()) "" else if (row.delayClass == DelayClass.ON_TIME) t(R.string.commute_on_time_short) else delayText(row.delay)

/** Short status of a row: cancelled, missed connection or an offered alternative. */
internal fun commuteStatusText(row: CommuteRow): String = when {
    row.status == TripStatus.CANCELLED -> t(R.string.commute_cancelled)
    row.status == TripStatus.BROKEN -> t(R.string.commute_connection_missed_short)
    row.alternative -> t(R.string.commute_alternative_short)
    else -> ""
}

/** Line chip in the line's own colours (readable text on it), or in the outline colour when the line has none. */
internal fun bindLineChip(context: Context, views: RemoteViews, id: Int, line: String, lineBg: String, lineFg: String) {
    views.setViewVisibility(id, if (line.isBlank()) View.GONE else View.VISIBLE)
    if (line.isBlank()) return
    views.setTextViewText(id, line)
    val text = context.getColor(R.color.widget_text)
    val bgHex = expandHexColor(lineBg)
    val bg = bgHex?.let { runCatching { Color.parseColor(it) }.getOrNull() }
    val fill: Int
    if (bg != null) {
        val fgGiven = expandHexColor(lineFg)?.let { runCatching { Color.parseColor(it) }.getOrNull() }
        val fg = if (fgGiven != null && contrastRatio(fgGiven, bg) >= 3.0) fgGiven
            else if (contrastRatio(Color.WHITE, bg) >= contrastRatio(Color.BLACK, bg)) Color.WHITE else Color.BLACK
        views.setTextColor(id, fg)
        fill = bg
    } else {
        views.setTextColor(id, text)
        fill = context.getColor(R.color.widget_outline)
    }
    if (Build.VERSION.SDK_INT >= 31) views.setColorStateList(id, "setBackgroundTintList", ColorStateList.valueOf(fill))
    else views.setInt(id, "setBackgroundColor", fill)
}

/** One list row. Public to the module so tests can inspect it. */
internal fun commuteRowViews(
    context: Context, row: CommuteRow, wide: Boolean, routeId: String, arrival: Boolean = wide, occupancy: Boolean = wide, requestCode: Int = -1, now: Long = 0L,
    /** Where the row goes: null names [CommuteRow.toward] in full, empty says nothing (the list groups by direction), else this short name. */
    toward: String? = null,
    /** "instead of 07:05" when this trip replaces one that does not run; it takes the place of the "Alt." label. */
    instead: String = "",
): RemoteViews {
    val views = RemoteViews(context.packageName, if (wide) R.layout.widget_commute_row else R.layout.widget_commute_row_compact)
    val unusable = row.unusable()
    views.setTextViewText(R.id.row_dep, if (unusable) struck(row.departClock) else row.departClock)
    views.setTextColor(R.id.row_dep, context.getColor(if (unusable) R.color.widget_muted else R.color.widget_text))
    views.setTextOrGone(R.id.row_delay, commuteDelayText(row))
    views.setTextColor(R.id.row_delay, context.getColor(delayTone(row).ink))
    bindLineChip(context, views, R.id.row_line, row.line, row.lineBg, row.lineFg)
    val status = if (instead.isNotBlank()) "" else commuteStatusText(row)
    views.setPill(context, R.id.row_status, status, if (unusable) WidgetTone.DANGER else WidgetTone.ACCENT)
    // "instead of 07:05" first (red), then where it goes ("→ Testdorf"), then the platform (amber when it changed).
    val line = SpannableStringBuilder()
    fun add(text: String, color: Int?, bold: Boolean = false) {
        if (text.isBlank()) return
        if (line.isNotEmpty()) line.append(" · ")
        val start = line.length
        line.append(text)
        if (color != null) line.setSpan(ForegroundColorSpan(context.getColor(color)), start, line.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        if (bold) line.setSpan(android.text.style.StyleSpan(android.graphics.Typeface.BOLD), start, line.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    add(instead, R.color.widget_alert, bold = true)
    val goes = toward ?: row.toward
    add(if (goes.isBlank()) "" else t(R.string.commute_row_toward, goes), null)
    add(if (row.platform.isBlank()) "" else t(R.string.commute_platform_short, row.platform), if (row.platformChanged) R.color.widget_warning else null)
    views.setTextOrGone(R.id.row_platform, line)
    views.setTextColor(R.id.row_platform, context.getColor(R.color.widget_muted))
    views.setTextOrGone(R.id.row_in, if (now > 0L) commuteRowWhenText(row, now) else "")
    if (wide) views.setTextOrGone(R.id.row_transfers, if (unusable) "" else commuteTransfersText(row.transfers))
    if (wide) views.setTextOrGone(R.id.row_arrive, if (row.arriveClock.isBlank() || !arrival) "" else t(R.string.commute_arrive_short, row.arriveClock))
    val occ = when (row.occupancy) { 1 -> R.drawable.ic_occ_1; 2 -> R.drawable.ic_occ_2; 3 -> R.drawable.ic_occ_3; else -> 0 }
    if (wide) views.setViewVisibility(R.id.row_occ, if (occ == 0 || unusable || !occupancy) View.GONE else View.VISIBLE)
    if (wide && occ != 0) {
        views.setImageViewResource(R.id.row_occ, occ)
        views.setContentDescription(R.id.row_occ, commuteOccupancyText(row.occupancy))
    }
    val target = CommuteWidget.commuteOpenIntent(context, routeId, row.tripId, row.plannedDeparture)
    if (requestCode >= 0) {
        // One request code per row: intents that differ only in their extras would otherwise share a PendingIntent.
        views.setOnClickPendingIntent(R.id.row_root, PendingIntent.getActivity(context, requestCode, target, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
    } else {
        for (id in if (wide) intArrayOf(R.id.row_root, R.id.row_dep, R.id.row_delay, R.id.row_line, R.id.row_status, R.id.row_platform, R.id.row_transfers, R.id.row_arrive) else intArrayOf(R.id.row_root, R.id.row_dep, R.id.row_delay, R.id.row_line, R.id.row_status, R.id.row_platform)) {
            views.setOnClickFillInIntent(id, target)
        }
    }
    return views
}
