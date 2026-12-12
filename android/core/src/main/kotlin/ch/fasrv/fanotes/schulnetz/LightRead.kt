package ch.fasrv.fanotes.schulnetz

import java.net.URI

/**
 * Decisions of the light read: the plain HTML of a school page comes from a same-origin fetch() inside the
 * already signed-in WebView instead of a full navigation (images, CSS, scripts, capture delay).
 *
 * Pages that still navigate, and why:
 *  - "start" (page 1): the first page of every read; it may run the Microsoft sign-in chain, and it opens the
 *    document the later fetches run in.
 *  - "stundenplan" (22202, first load): its parsers have a fallback on the JavaScript-rendered DOM
 *    (parseRenderedTimetable, and the scheduler.getEvents() note the capture script reads).
 *  - "stundenplan-wochen" / "stundenplan-typen" (22202 again): the Agenda toggle path reads its state and its toggle
 *    link from these pages and the toggle fetch takes its Referer from the open document; that path stays as it was.
 *  - loginto / sign-in, loadAfterScript, anything else not listed below.
 * The pages in [LIGHT_READ_LABELS] are parsed from raw HTML by the server too (schulnetz-web.mjs get()).
 */
val LIGHT_READ_LABELS = setOf("noten", "absenzen", "konto", "termine", "pruefungen", "pruefungen-wochen")

/** Seconds a light fetch may take before the one fallback navigation starts. */
const val LIGHT_FETCH_BUDGET_S = 15L

/** A URL a light fetch may request: a plain index.php read page of a school host, never sign-in, logout or 9999. */
fun lightReadUrlAllowed(url: String): Boolean {
    if (isForcedLogoutUrl(url) || schulnetzActionBlocked(url) || !webReadAllowed(url) || mayRunSignIn(url)) return false
    val parsed = runCatching { URI(url) }.getOrNull() ?: return false
    if (!(parsed.rawPath ?: "").lowercase().endsWith("/index.php")) return false
    return pageIdOf(url)?.let { it != "9999" && it != "1" } ?: false
}

/**
 * True when [url] may be fetched from the open document [documentUrl]: it is a school page of the same host,
 * and the previous read in this browser ended on a usable school page ([previousUsable]).
 */
fun lightReadMayFetch(url: String, documentUrl: String, previousUsable: Boolean): Boolean {
    if (!previousUsable || !lightReadUrlAllowed(url) || !webReadAllowed(documentUrl)) return false
    val target = runCatching { URI(url).host }.getOrNull()?.lowercase().orEmpty()
    val open = runCatching { URI(documentUrl).host }.getOrNull()?.lowercase().orEmpty()
    return target.isNotEmpty() && target == open
}

/**
 * Why a fetched answer is not a usable school page (the caller then navigates once), or null when it is.
 * The fetch uses redirect:'manual': a redirect (to the login, a logout, a foreign host) arrives as an opaque
 * redirect with status 0 and no body, so nothing behind it was requested and it is rejected here.
 */
fun lightFetchRejection(requestedUrl: String, finalUrl: String, status: Int, error: String?, body: String): String? {
    if (!error.isNullOrBlank()) return "error"
    if (status == 0) return "redirect"
    if (status !in 200..299) return "status"
    val requested = runCatching { URI(requestedUrl) }.getOrNull()
    val final = runCatching { URI(finalUrl) }.getOrNull() ?: return "final-url"
    if (!final.host.equals(requested?.host, ignoreCase = true)) return "host"
    if (!lightReadUrlAllowed(finalUrl) || pageIdOf(finalUrl) != pageIdOf(requestedUrl)) return "guard"
    if (body.isBlank()) return "blank"
    if (classifySchulnetzPage(finalUrl, body).problem != SessionProblem.NONE) return "problem"
    return null
}

/** True when the page a read delivered is a usable school page: the next light fetch may run in its document. */
fun usableSchoolPage(finalUrl: String, body: String, error: String?): Boolean {
    if (!error.isNullOrBlank() || body.isBlank()) return false
    val host = runCatching { URI(finalUrl).host }.getOrNull()?.lowercase().orEmpty()
    return schoolHostAllowed(host) && classifySchulnetzPage(finalUrl, body).problem == SessionProblem.NONE
}

private fun pageIdOf(url: String): String? = Regex("""(?:^|[?&])pageid=(\d+)""", RegexOption.IGNORE_CASE).find(url.substringAfter('?', ""))?.groupValues?.get(1)
