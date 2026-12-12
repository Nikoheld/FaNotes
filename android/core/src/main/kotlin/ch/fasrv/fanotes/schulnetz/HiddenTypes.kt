package ch.fasrv.fanotes.schulnetz

import java.net.URI

/*
 * Agenda types hidden in schulNetz. Page 22202 ("Schülerinnen- und Schülerplan") prints one toggle link per type
 * (index.php?pageid=22202&id=…&transid=…&eventtype=0_stp). A visible type's link carries mdl-button--raised; a hidden
 * one does not. Its scheduler returns only visible types. A GET of the link FLIPS a stored per-user preference, so the
 * general guards (webReadAllowed, schulnetzCallAllowed) reject every eventtype URL and only [agendaToggleAllowed] lets
 * one through, for the toggle path of a full read. Server mirror: agendaToggle* in fanotes-site/schulnetz-logic.mjs.
 */

/** The types a read may switch on for its scan and back off afterwards, in the order they are switched. */
val AGENDA_TOGGLE_CODES: List<String> = listOf("0_stp", "5_trm", "1_pru")

private val EVENTTYPE_CODE = Regex("""^\d_[a-z]{3}$""")
private val ANCHOR_TAG = Regex("""<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>""", RegexOption.IGNORE_CASE)
private val TRANSID_OR_ID = Regex("""^[A-Za-z0-9]{4,64}$""")

private fun attributeOf(attrs: String, name: String): String? {
    val match = Regex("""(?:^|\s)$name\s*=\s*(?:"([^"]*)"|'([^']*)')""", RegexOption.IGNORE_CASE).find(attrs) ?: return null
    return match.groups[1]?.value ?: match.groups[2]?.value
}

private fun decodeAmp(value: String): String = value
    .replace(Regex("&amp;", RegexOption.IGNORE_CASE), "&")
    .replace(Regex("&#0*38;"), "&")
    .replace(Regex("&#x0*26;", RegexOption.IGNORE_CASE), "&")

/** One eventtype toggle link of a page: [href] with entities decoded, [raised] when the type is shown. */
data class AgendaToggleLink(val code: String, val href: String, val raised: Boolean)

enum class AgendaToggleState { ON, OFF, UNKNOWN }

fun agendaToggleLinks(html: String): List<AgendaToggleLink> = ANCHOR_TAG.findAll(html).mapNotNull { match ->
    val attrs = match.groupValues[1]
    val href = decodeAmp(attributeOf(attrs, "href") ?: return@mapNotNull null)
    val query = href.substringBefore('#').substringAfter('?', "")
    val codes = query.split('&').filter { it.substringBefore('=').lowercase() == "eventtype" }.map { it.substringAfter('=', "") }
    val code = codes.singleOrNull()?.takeIf { EVENTTYPE_CODE.matches(it) } ?: return@mapNotNull null
    val classes = attributeOf(attrs, "class").orEmpty().split(Regex("\\s+"))
    AgendaToggleLink(code, href, "mdl-button--raised" in classes)
}.toList()

/** ON, OFF, or UNKNOWN (no link, or links that disagree): a toggle is only ever sent on a clear state. */
fun agendaToggleState(html: String, code: String): AgendaToggleState {
    val links = agendaToggleLinks(html).filter { it.code == code }
    return when {
        links.isEmpty() -> AgendaToggleState.UNKNOWN
        links.all { it.raised } -> AgendaToggleState.ON
        links.none { it.raised } -> AgendaToggleState.OFF
        else -> AgendaToggleState.UNKNOWN
    }
}

/** The types a page shows as hidden, sorted. A page without toggle links says nothing (empty: treat as visible). */
fun hiddenEventTypes(html: String): Set<String> =
    agendaToggleLinks(html).map { it.code }.toSortedSet().filterTo(sortedSetOf()) { agendaToggleState(html, it) == AgendaToggleState.OFF }

/** True for a 22202 page (it prints its own type toggles). */
fun agendaPlanPage(html: String): Boolean =
    agendaToggleLinks(html).any { Regex("""(?:^|[?&])pageid=22202(?:&|$)""").containsMatchIn(it.href) }

private fun rootUri(baseUrl: String): URI? = runCatching { URI(baseUrl.trim().trimEnd('/') + "/") }.getOrNull()
private fun resolvedIn(href: String, base: URI): String? = runCatching { base.resolve(href.trim()).toString() }.getOrNull()

/**
 * The URL shape alone of a type toggle: https school host, path ending in /index.php, query exactly pageid, id,
 * transid, eventtype (each once, plain values), pageid 22202, eventtype 0_stp, 5_trm or 1_pru, nothing naming an
 * action. The browser checks this before it sends; [agendaToggleAllowed] adds the session and the page.
 */
fun agendaToggleShapeAllowed(url: String): Boolean {
    val parsed = runCatching { URI(url) }.getOrNull() ?: return false
    if (!parsed.scheme.equals("https", true) || parsed.rawUserInfo != null || parsed.rawFragment != null) return false
    val host = parsed.host?.lowercase().orEmpty()
    if (isIpLiteral(host) || !schoolHostAllowed(host) || parsed.port != -1) return false
    if (!(parsed.rawPath ?: "").endsWith("/index.php")) return false
    val raw = parsed.rawQuery ?: return false
    if (raw.contains("action", ignoreCase = true) || raw.contains('%') || raw.contains('+')) return false
    val parts = raw.split('&')
    val pairs = parts.associate { it.substringBefore('=') to it.substringAfter('=', "") }
    if (parts.size != 4 || pairs.size != 4 || pairs.keys != setOf("pageid", "id", "transid", "eventtype")) return false
    if (parts.any { !it.contains('=') }) return false
    if (pairs["pageid"] != "22202" || pairs["eventtype"] !in AGENDA_TOGGLE_CODES) return false
    return TRANSID_OR_ID.matches(pairs["transid"].orEmpty()) && TRANSID_OR_ID.matches(pairs["id"].orEmpty())
}

/**
 * The one check a type toggle passes (the general guards reject it): [agendaToggleShapeAllowed], on the host and path
 * of [baseUrl], id equal to this session's [sessionId], and the very link printed in [html] (the page loaded last).
 */
fun agendaToggleAllowed(url: String, html: String, sessionId: String, baseUrl: String): Boolean {
    if (!agendaToggleShapeAllowed(url) || sessionId.isBlank()) return false
    val parsed = runCatching { URI(url) }.getOrNull() ?: return false
    val base = rootUri(baseUrl) ?: return false
    if (!parsed.host.equals(base.host, true) || parsed.port != base.port) return false
    if (parsed.rawPath != "${base.rawPath ?: "/"}index.php") return false
    val pairs = parsed.rawQuery.split('&').associate { it.substringBefore('=') to it.substringAfter('=', "") }
    if (!pairs["id"].equals(sessionId, ignoreCase = true)) return false
    val code = pairs["eventtype"]
    return agendaToggleLinks(html).any { it.code == code && resolvedIn(it.href, base) == parsed.toString() }
}

/** The toggle link of [code] printed in [html], resolved, or null unless exactly one such link passes [agendaToggleAllowed]. */
fun agendaToggleUrl(html: String, code: String, baseUrl: String, sessionId: String): String? {
    if (code !in AGENDA_TOGGLE_CODES) return null
    val base = rootUri(baseUrl) ?: return null
    val targets = agendaToggleLinks(html).filter { it.code == code }.map { resolvedIn(it.href, base) }.toSet()
    val target = targets.singleOrNull() ?: return null
    return target.takeIf { agendaToggleAllowed(it, html, sessionId, baseUrl) }
}

/**
 * A type a read switched on and has not yet seen off again is stored (`code:epochMillis`, joined by commas) before the
 * toggle is sent, and every later read switches it back off. After this long it is dropped instead: the owner may
 * have shown the type again on purpose by then. Server mirror: AGENDA_PENDING_MS (schulnetz-logic.mjs).
 */
const val AGENDA_PENDING_MS = 24L * 60 * 60 * 1000

/** The stored pending types that still count at [now]. Anything malformed, expired or from the future is dropped. */
fun agendaPendingKept(stored: String, now: Long): Map<String, Long> =
    stored.split(',').mapNotNull { part ->
        val code = part.substringBefore(':').trim()
        val at = part.substringAfter(':', "").trim().toLongOrNull() ?: return@mapNotNull null
        if (code !in AGENDA_TOGGLE_CODES || now - at >= AGENDA_PENDING_MS || at > now + 60_000) null else code to at
    }.toMap()

/** The text to store for exactly [codes]: a code that was pending keeps its time, a new one gets [now]. */
fun agendaPendingText(stored: String, codes: Collection<String>, now: Long): String {
    val kept = agendaPendingKept(stored, now)
    return AGENDA_TOGGLE_CODES.filter { it in codes }.joinToString(",") { "$it:${kept[it] ?: now}" }
}

/**
 * Stored exams of the [weeks] (Mondays) just replaced that [exams] no longer lists, neither by their own id nor at the
 * same time. One that only the timetable feed lists also vanishes when its Agenda type is hidden.
 */
fun vanishedExams(previous: List<AgendaEvent>, exams: List<AgendaEvent>, weeks: Set<String>): List<AgendaEvent> {
    val listed = distinctExams(exams)
    return previous.filter { event ->
        weekMondayKey(event.start) in weeks &&
            !(event.id.isNotBlank() && !positionalScheduleId(event) && listed.any { it.id == event.id }) &&
            distinctExams(listed + event).size > listed.size
    }
}

/** A stored hiddenTypes list, cleaned: known code shape, unique, sorted. */
fun cleanHiddenTypes(codes: Collection<String>): List<String> = codes.filter { EVENTTYPE_CODE.matches(it) }.toSortedSet().toList()

/** A query or body that names schulNetz's Agenda type toggle (eventtype=…), also percent-encoded. */
fun mentionsEventType(value: String): Boolean {
    val blob = value.lowercase()
    if (blob.contains("eventtype")) return true
    val decoded = runCatching { java.net.URLDecoder.decode(blob.replace("+", "%2b"), "UTF-8") }.getOrNull()
        ?: Regex("%([0-9a-f]{2})").replace(blob) { it.groupValues[1].toInt(16).toChar().toString() }
    return decoded.contains("eventtype")
}

/** The planner hint: the hidden types whose data this read could not see, in display order (timetable, Termine, exams). */
fun hiddenTypeNotices(hidden: Collection<String>): List<String> = AGENDA_TOGGLE_CODES.filter { it in hidden }
