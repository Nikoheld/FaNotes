package ch.fasrv.fanotes.schulnetz

import org.jsoup.Jsoup
import java.net.URI
import java.time.DayOfWeek
import java.time.Duration
import java.time.LocalTime
import java.time.ZonedDateTime

/*
 * Background timing and sign-in helpers of the TAM connection: when the next check may run, how the
 * visible sign-in went, and the steps of the silent sign-in. All pure, so they are tested without a phone.
 */

private val DAY_START = LocalTime.of(7, 0)
private val SCHOOL_END = LocalTime.of(18, 0)
private val DAY_END = LocalTime.of(22, 0)

/**
 * Milliseconds until the next TAM check. School days (Monday to Friday, or Saturday with lessons; not in the
 * holidays) 07:00-18:00 every 20 min; other daytime 07:00-22:00 every 3 h; nothing from 22:00 to 07:00, the
 * next check is at 07:00. Battery saver: 60 min and 6 h. Never shorter than that interval.
 */
fun tamNextCheckMs(now: ZonedDateTime, lessonsToday: Boolean, holiday: Boolean, mode: BackgroundMode): Long {
    val saver = mode == BackgroundMode.SAVER
    val school = !holiday && (now.dayOfWeek in DayOfWeek.MONDAY..DayOfWeek.FRIDAY || now.dayOfWeek == DayOfWeek.SATURDAY && lessonsToday)
    val time = now.toLocalTime()
    fun nextMorning(): Long {
        var day = now.toLocalDate()
        if (!time.isBefore(DAY_START)) day = day.plusDays(1)
        return Duration.between(now, day.atTime(DAY_START).atZone(now.zone)).toMillis().coerceAtLeast(60_000L)
    }
    if (time.isBefore(DAY_START) || !time.isBefore(DAY_END)) return nextMorning()
    val gap = if (school && time.isBefore(SCHOOL_END)) (if (saver) 60L else 20L) else (if (saver) 360L else 180L)
    val candidate = now.plusMinutes(gap)
    val at = candidate.toLocalTime()
    // A check that would land in the night waits for the morning.
    if (candidate.toLocalDate() != now.toLocalDate() || !at.isBefore(DAY_END) || at.isBefore(DAY_START)) return nextMorning()
    return gap * 60_000L
}

/** What the visible sign-in passed through: tells the silent sign-in how to repeat it. */
class TamLoginTracker {
    private var microsoft = false
    private var oidc = false
    private val between = linkedSetOf<String>()

    /** A main-frame page of the sign-in. */
    fun visit(url: String) {
        val uri = runCatching { URI(url) }.getOrNull() ?: return
        if (!uri.scheme.equals("https", ignoreCase = true)) return
        val host = uri.host?.lowercase().orEmpty().ifBlank { return }
        if (host == TAM_HOST) {
            if (uri.path.orEmpty().lowercase().startsWith("/auth/oidc")) oidc = true
            return
        }
        if (isMicrosoftLoginHost(host)) microsoft = true
        if (oidc && between.size < 8) between += host
    }

    /** "oidc" (the school's central login), "azure" (Microsoft) or "form" (the password form). */
    val method: String get() = when {
        oidc -> TAM_METHOD_OIDC
        microsoft -> TAM_METHOD_AZURE
        else -> TAM_METHOD_FORM
    }

    /** The https hosts visited after the OIDC start, in order; empty for the other methods. */
    val hosts: List<String> get() = if (oidc) between.toList() else emptyList()
}

const val TAM_METHOD_AZURE = "azure"
const val TAM_METHOD_OIDC = "oidc"
const val TAM_METHOD_FORM = "form"

/** A silent sign-in works for Microsoft and the central login, never for the password form. */
fun tamSilentPossible(method: String): Boolean = method == TAM_METHOD_AZURE || method == TAM_METHOD_OIDC

/**
 * On the school's login page: the link the silent sign-in follows. For "azure" the Microsoft sign-in link, for
 * "oidc" the `/auth/oidc?school=` link; https only, `&amp;` unescaped. Null when the page has none.
 */
fun tamSilentLoginLink(html: String, method: String): String? {
    val doc = Jsoup.parse(html, "https://$TAM_HOST/")
    for (anchor in doc.select("a[href]")) {
        val raw = anchor.attr("href").replace("&amp;", "&").trim()
        val uri = runCatching { URI(if (raw.startsWith("/")) "https://$TAM_HOST$raw" else raw) }.getOrNull() ?: continue
        if (!uri.scheme.equals("https", ignoreCase = true)) continue
        val host = uri.host?.lowercase().orEmpty()
        val ok = when (method) {
            TAM_METHOD_AZURE -> host == "login.microsoftonline.com"
            TAM_METHOD_OIDC -> host == TAM_HOST && uri.path.orEmpty().startsWith("/auth/oidc") && uri.rawQuery.orEmpty().contains("school=")
            else -> false
        }
        if (ok) return uri.toString()
    }
    return null
}

/** How the page a silent TAM sign-in ended on reads. */
fun tamSilentOutcome(url: String, html: String, root: String, error: String?): SilentOutcome {
    if (unloadedPage(html, error)) return SilentOutcome.UNSETTLED
    if (tamSignedIn(url, html, root)) return SilentOutcome.SIGNED_IN
    val host = runCatching { URI(url).host }.getOrNull()?.lowercase().orEmpty()
    // A Microsoft page that stays asks for a password, a code or an account.
    if (isMicrosoftLoginHost(host)) return SilentOutcome.INTERACTIVE
    return SilentOutcome.FAILED
}

/** Identity hosts the hidden browser of a TAM connection may visit: Microsoft's, and the ones the sign-in stored. */
fun tamIdentityHostAllowed(host: String, stored: Set<String>): Boolean {
    val value = host.lowercase().removeSuffix(".")
    if (value.isEmpty() || isIpLiteral(value)) return false
    return isMicrosoftLoginHost(value) || stored.any { value == it || value.endsWith(".$it") }
}

/** A full read at least this often, by the background check or by opening the app. */
const val TAM_FULL_EVERY_MS = 6 * 3_600_000L

/** A good read this recent makes the next opening of the app a light read. */
const val TAM_LIGHT_OPEN_MS = 30 * 60_000L

/**
 * Whether a read for [caller] is light. A pull-to-refresh, the refresh button and a read right after signing in are
 * full, and so is whichever read comes first when the last full one is [TAM_FULL_EVERY_MS] old (later weeks, holidays and
 * school appointments come only with a full read). Else the background check is light, and an opening is when the last
 * good read is under 30 minutes old.
 */
fun tamReadLight(caller: String, lastOkAt: Long, lastFullAt: Long, now: Long): Boolean = when {
    caller.startsWith("tam-full") || caller.contains("pull") || caller.contains("button") || caller == "settings" || caller.contains("login") -> false
    lastFullAt <= 0L || now < lastFullAt || now - lastFullAt >= TAM_FULL_EVERY_MS -> false
    caller.startsWith("tam-check") -> true
    else -> lastOkAt > 0L && now >= lastOkAt && now - lastOkAt < TAM_LIGHT_OPEN_MS
}
