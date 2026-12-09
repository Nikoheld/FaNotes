package ch.fasrv.fanotes.schulnetz

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalDateTime

/** One dish of the Mensa menu. Prices are CHF, null when the page did not give one. */
data class MensaMenu(val name: String, val description: String, val label: String, val price: Double?, val studentPrice: Double?)

data class MensaDay(val date: LocalDate, val closed: Boolean, val note: String, val menus: List<MensaMenu>)

data class MensaFeed(val fetchedAt: String, val stale: Boolean, val days: List<MensaDay>)

private fun JsonValue.Obj.number(key: String): Double? = double(key)?.takeIf { it.isFinite() && it >= 0 }

/** Reads the server's /mensa body. Odd or missing parts are skipped; null when it is not a Mensa body at all. */
fun parseMensaFeed(json: String): MensaFeed? {
    val root = runCatching { parseJson(json) as? JsonValue.Obj }.getOrNull() ?: return null
    val rows = root.array("days") ?: return null
    val days = rows.items.mapNotNull { row ->
        val day = row as? JsonValue.Obj ?: return@mapNotNull null
        val date = runCatching { LocalDate.parse(day.string("date").orEmpty()) }.getOrNull() ?: return@mapNotNull null
        val menus = day.array("menus")?.items.orEmpty().mapNotNull { item ->
            val menu = item as? JsonValue.Obj ?: return@mapNotNull null
            val name = menu.string("name").orEmpty().trim()
            if (name.isEmpty()) null
            else MensaMenu(name, menu.string("description").orEmpty().trim(), menu.string("label").orEmpty().trim(), menu.number("price"), menu.number("studentPrice"))
        }
        MensaDay(date, day.bool("closed") == true || menus.isEmpty(), day.string("note").orEmpty().trim(), menus)
    }
    return MensaFeed(root.string("fetchedAt").orEmpty(), root.bool("stale") == true, days.sortedBy { it.date })
}

/** The day [pickMensaDay] aims at: today, or the next school day after 14:00 and on weekends. */
fun mensaTargetDate(now: LocalDateTime): LocalDate {
    var target = now.toLocalDate()
    if (target.dayOfWeek >= DayOfWeek.SATURDAY || now.hour >= 14) {
        do { target = target.plusDays(1) } while (target.dayOfWeek >= DayOfWeek.SATURDAY)
    }
    return target
}

/** Today's menu; after 14:00 or on a weekend the next school day's. null when that day is not known. */
fun pickMensaDay(days: List<MensaDay>, now: LocalDateTime): MensaDay? {
    val target = mensaTargetDate(now)
    return days.firstOrNull { it.date == target }
}

/** One slot of the week screen. [day] is null when the feed has nothing for that school day. */
data class MensaWeekSlot(val date: LocalDate, val day: MensaDay?, val nextWeek: Boolean)

/**
 * The school days (Monday to Friday) the week screen offers: all of the current week, then next week's
 * when the feed knows at least one day of it. Days of other weeks are left out. On a weekend the
 * "current" week is the one that just ended.
 */
fun mensaWeekSlots(days: List<MensaDay>, today: LocalDate): List<MensaWeekSlot> {
    val monday = today.with(DayOfWeek.MONDAY)
    val byDate = days.associateBy { it.date }
    fun week(start: LocalDate, next: Boolean) = (0L..4L).map { start.plusDays(it) }.map { MensaWeekSlot(it, byDate[it], next) }
    val nextMonday = monday.plusWeeks(1)
    val nextWeek = week(nextMonday, true)
    return week(monday, false) + if (nextWeek.any { it.day != null }) nextWeek else emptyList()
}

/**
 * The date to select first: the one [pickMensaDay] would show. When the feed does not offer it (for example
 * Friday afternoon without next week), today if listed, else the closest earlier listed day, else the first.
 */
fun mensaPreselectedDate(slots: List<MensaWeekSlot>, now: LocalDateTime): LocalDate? {
    if (slots.isEmpty()) return null
    val target = mensaTargetDate(now)
    val dates = slots.map { it.date }
    return when {
        target in dates -> target
        now.toLocalDate() in dates -> now.toLocalDate()
        else -> dates.lastOrNull { it < target } ?: dates.first()
    }
}

/** "13.50" style amount for the student price; whole francs keep two decimals too. */
fun mensaPrice(value: Double): String = String.format(java.util.Locale.ROOT, "%.2f", value)

private const val MINUTE_MS = 60_000L
private const val HOUR_MS = 3_600_000L
/** A feed that lacks a day the server normally publishes is asked again after this long at the earliest. */
private const val MENSA_INCOMPLETE_RETRY_MS = 10 * MINUTE_MS

/** Wait before the next try after [failures] failed requests in a row: 1, 2, 5, then 10 minutes. */
fun mensaRetryDelayMillis(failures: Int): Long = when {
    failures <= 0 -> 0L
    failures == 1 -> MINUTE_MS
    failures == 2 -> 2 * MINUTE_MS
    failures == 3 -> 5 * MINUTE_MS
    else -> 10 * MINUTE_MS
}

/**
 * True when the cached feed has no menu entry for the day the card aims at ([mensaTargetDate]) or for a
 * later school day of that week. Days before today are not missed: they are over.
 */
fun mensaFeedIncomplete(feed: MensaFeed, now: LocalDateTime): Boolean {
    val target = mensaTargetDate(now)
    val known = feed.days.mapTo(HashSet()) { it.date }
    if (target !in known) return true
    val first = maxOf(now.toLocalDate(), target.with(DayOfWeek.MONDAY))
    return generateSequence(first) { it.plusDays(1) }.takeWhile { it <= target.with(DayOfWeek.FRIDAY) }.any { it !in known }
}

/**
 * Whether the phone should ask the server for the Mensa menu now.
 *
 * - never fetched: yes;
 * - after a failed attempt: not before [mensaRetryDelayMillis] (1, 2, 5, 10 min) has passed;
 * - never more often than once a minute;
 * - the cache lacks the target day or a later school day of its week: yes once the last attempt is 10 minutes old;
 * - otherwise when the cache is older than 3 hours on school days 06-15 Zurich time, 12 hours at other times.
 *
 * [fetchedAtMillis] is the last good fetch (0 = none), [lastAttemptMillis] the last try of any outcome (0 = none),
 * [failures] the failed tries in a row since the last good one.
 */
fun mensaRefreshDue(feed: MensaFeed?, fetchedAtMillis: Long, lastAttemptMillis: Long, failures: Int, nowMillis: Long): Boolean {
    val sinceAttempt = if (lastAttemptMillis > 0) nowMillis - lastAttemptMillis else Long.MAX_VALUE
    // A clock that went back must not block a retry for long.
    if (sinceAttempt in 0 until MINUTE_MS) return false
    if (failures > 0 && sinceAttempt in 0 until mensaRetryDelayMillis(failures)) return false
    if (feed == null || fetchedAtMillis <= 0) return true
    val local = java.time.Instant.ofEpochMilli(nowMillis).atZone(SCHOOL_ZONE).toLocalDateTime()
    val lastTry = maxOf(fetchedAtMillis, lastAttemptMillis)
    if (mensaFeedIncomplete(feed, local) && (nowMillis - lastTry !in 0 until MENSA_INCOMPLETE_RETRY_MS)) return true
    val schoolHours = local.dayOfWeek < DayOfWeek.SATURDAY && local.hour in 6 until 15
    val age = nowMillis - fetchedAtMillis
    return age < 0 || age > (if (schoolHours) 3 else 12) * HOUR_MS
}
