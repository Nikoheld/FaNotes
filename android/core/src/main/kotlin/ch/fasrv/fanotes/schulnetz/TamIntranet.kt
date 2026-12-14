package ch.fasrv.fanotes.schulnetz

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.net.URI
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.temporal.TemporalAdjusters

/*
 * TAM intranet (https://intranet.tam.ch/<school>), the platform of the Zurich Sek II schools, as a
 * second provider next to Schulnetz. There is no official API. What this reads follows a map of the
 * site made with a student account (signed in by the owner); Kanti+ never sees the password.
 *
 *  - sign-in: the school's own page in a WebView (password, Microsoft/Azure, "Zentrale Anmeldung",
 *    captcha or SMS code). Signed in means the page has `id="identity"` and `getAllPersonalInfos(`.
 *    csrfToken and loginpassword are on both the login page and signed-in pages and say nothing.
 *    An expired session never answers 401 or a redirect: every address answers HTTP 200 with the login page.
 *  - set-up page: GET <root>/default/calendar/index (person id, periods, work week), cached in TamSetup.
 *  - timetable: POST <root>/timetable/ajax-get-timetable (TamTimetable.kt).
 *  - grades: POST gradebook/ajax-get-courses-for-period and ajax-list-get-grades (TamGrades.kt).
 *  - absences: GET <root>/default/list/index/list/102 (TamAbsences.kt).
 *  - school appointments: GET <root>/index/all-appointments (TamAbsences.kt).
 *  - calendar export: the user's own link (…/rest/ics/…/calendar.ics), when they add it.
 */

const val TAM_HOST = "intranet.tam.ch"
private val TAM_SLUG = Regex("^[a-z0-9][a-z0-9-]{1,19}$")

/** "https://intranet.tam.ch/bmz", from that URL, a deeper page of it, or the bare school code "bmz". */
fun tamSchoolRoot(input: String?): String? {
    val raw = input?.trim().orEmpty()
    if (raw.isBlank()) return null
    val slug = if (!raw.contains('/') && !raw.contains('.')) raw.lowercase() else {
        val uri = runCatching { URI(if (raw.contains("://")) raw else "https://$raw") }.getOrNull() ?: return null
        if (!uri.host.equals(TAM_HOST, ignoreCase = true)) return null
        if (uri.scheme != null && !uri.scheme.equals("https", ignoreCase = true)) return null
        uri.path.orEmpty().trim('/').substringBefore('/').lowercase()
    }
    if (!slug.matches(TAM_SLUG) || slug in TAM_RESERVED) return null
    return "https://$TAM_HOST/$slug"
}

/** Path segments of intranet.tam.ch that are not schools. */
private val TAM_RESERVED = setOf("auth", "themes", "public", "rest", "js", "css", "img", "images", "default", "logout")

fun tamSlug(root: String): String = runCatching { URI(root).path.trim('/').substringBefore('/') }.getOrNull().orEmpty()

/** First path segment of a TAM address: the school. */
private fun firstSegment(path: String): String = path.trimStart('/').substringBefore('/')

private val IDENTITY_MARKER = Regex("""id\s*=\s*["']identity["']""")
private val CLASS_ATTR = Regex("""class\s*=\s*["']([^"']*)["']""")
private val LOGIN_USER_INPUT = Regex("""<input\b[^>]*\bname\s*=\s*["']loginuser["'][^>]*>""", RegexOption.IGNORE_CASE)
private val HIDDEN_TYPE = Regex("""type\s*=\s*["']hidden["']""", RegexOption.IGNORE_CASE)

/** The page carries the identity block of a signed-in person. */
fun tamHasIdentity(html: String): Boolean = IDENTITY_MARKER.containsMatchIn(html) && html.contains("getAllPersonalInfos(")

/**
 * True on a signed-in intranet page of this school: https, host intranet.tam.ch, the first path segment is
 * exactly the school, and the page shows who is signed in. csrfToken and loginpassword say nothing.
 */
fun tamSignedIn(url: String, html: String, root: String): Boolean {
    val uri = runCatching { URI(url) }.getOrNull() ?: return false
    if (!uri.scheme.equals("https", ignoreCase = true) || !uri.host.equals(TAM_HOST, ignoreCase = true)) return false
    val slug = tamSlug(root)
    if (slug.isBlank() || firstSegment(uri.path.orEmpty()) != slug) return false
    return tamHasIdentity(html)
}

/** The login page: the visible login form, or a text input `loginuser`, and no identity block. */
fun tamLoginPage(html: String): Boolean {
    if (tamHasIdentity(html)) return false
    val form = CLASS_ATTR.findAll(html).any { match ->
        val classes = match.groupValues[1].split(Regex("""\s+"""))
        "login-form" in classes && "showForm" in classes
    }
    if (form) return true
    return LOGIN_USER_INPUT.findAll(html).any { !HIDDEN_TYPE.containsMatchIn(it.value) }
}

fun tamCsrfToken(html: String): String? = Regex("""csrfToken\s*=\s*['"](\w+)['"]""").find(html)?.groupValues?.get(1)

private val PERSON_ID_PATTERNS = listOf(
    Regex("""getAllPersonalInfos\(\s*['"](\d{1,12})['"]"""),
    Regex("""var\s+userId\s*=\s*["'](\d{1,12})["']"""),
    Regex("""administration\.personData\s*=\s*\{\s*"personId"\s*:\s*"?(\d{1,12})"""),
    Regex("""personData\s*=\s*\[\s*\{\s*"PersonID"\s*:\s*"(\d{1,12})""""),
)

/** The signed-in person's id. Tried in this order: the identity link, userId, the timetable's personData, list 30. */
fun tamPersonId(html: String): String? {
    for (pattern in PERSON_ID_PATTERNS) pattern.find(html)?.let { return it.groupValues[1] }
    return null
}

/** The school the page itself names (`school='bmz'` in its globals), or blank. */
fun tamPageSchool(html: String): String =
    Regex("""var\s+env\s*=\s*['"][^'"]*['"]\s*,\s*school\s*=\s*['"]([^'"]*)['"]""").find(html)?.groupValues?.get(1).orEmpty()

/** How one answer of the intranet reads. */
enum class TamAnswer { OK, SIGNED_OUT, FAILED }

private val ERROR_PAGE = Regex("""Es ist ein Fehler aufgetreten""")

/**
 * What an ajax answer says about the session. JSON is fine. The login page is a signed-out session (the site
 * answers 200 with it). A server error, an empty body, an error page or any other page (maintenance, a network's own
 * login) is a failed read and never a verdict about the sign-in: nobody is asked to sign in because of it.
 */
fun tamAjaxAnswer(status: Int, body: String): TamAnswer {
    if (status !in 200..299 || body.isBlank()) return TamAnswer.FAILED
    val trimmed = body.trimStart()
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        return if (runCatching { parseJson(trimmed) }.isSuccess) TamAnswer.OK else TamAnswer.FAILED
    }
    if (ERROR_PAGE.containsMatchIn(body)) return TamAnswer.FAILED
    // No ajax answer is a signed-in page, so the login fields alone are enough here.
    return if (tamLoginPage(body) || body.contains("loginuser") && body.contains("loginpassword")) TamAnswer.SIGNED_OUT else TamAnswer.FAILED
}

/** What an HTML page answer says: signed in (OK), the login page (SIGNED_OUT), or an error or odd page (FAILED). */
fun tamPageAnswer(status: Int, url: String, body: String, root: String): TamAnswer {
    if (status !in 200..299 || body.isBlank()) return TamAnswer.FAILED
    if (tamSignedIn(url, body, root)) return TamAnswer.OK
    if (tamLoginPage(body)) return TamAnswer.SIGNED_OUT
    return TamAnswer.FAILED
}

/** The module prefix `/default` is optional in every address of the site. */
private fun tamRest(path: String, slug: String): String? {
    if (path != "/$slug" && !path.startsWith("/$slug/")) return null
    var rest = path.removePrefix("/$slug")
    if (rest.startsWith("/default/") && rest.length > "/default/".length) rest = rest.removePrefix("/default")
    return rest
}

private val READ_GET = setOf("", "/", "/calendar/index", "/list/index/list/102", "/index/all-appointments", "/gradebook/ajax-get-periods")
private val READ_POST = setOf("/timetable/ajax-get-timetable", "/gradebook/ajax-get-courses-for-period", "/gradebook/ajax-list-get-grades")

/**
 * The read allow-list for TAM: these addresses and no others (query allowed). GET: the school page, the
 * set-up page, absences (list 102), school appointments, the periods list and the calendar export.
 * POST (queries that change nothing): the timetable week, the courses of a period and a course's grades.
 * Sign-in, logout, saves, enrolment and everything else never run.
 */
fun tamReadAllowed(method: String, url: String, root: String): Boolean {
    val uri = runCatching { URI(url) }.getOrNull() ?: return false
    if (!uri.scheme.equals("https", ignoreCase = true) || !uri.host.equals(TAM_HOST, ignoreCase = true)) return false
    if (uri.port != -1 && uri.port != 443 || uri.userInfo != null) return false
    val slug = tamSlug(root)
    if (slug.isBlank()) return false
    val rest = tamRest(uri.path.orEmpty(), slug) ?: return false
    return when (method.uppercase()) {
        "GET" -> rest in READ_GET || rest.startsWith("/rest/ics/") && rest.endsWith("calendar.ics")
        "POST" -> rest in READ_POST
        else -> false
    }
}

/** Parts of an address that write, send, enrol, end the session or show other people's data (map sections 7 and 9.7). */
private val BLOCKED_PARTS = listOf(
    "/enrollment", "update-person-news", "/index/timeout", "/absence/confirm", "ajax-admin", "cloudfs", "get-all-users",
    "/list/getlist/", "ajax-get-resources", "ajax-create", "ajax-update", "ajax-destroy", "ajax-deactivate", "ajax-remove",
    "ajax-save", "ajax-set", "ajax-delete", "reservation", "instrumental", "send-case", "send-mail", "sendmail", "change-password",
    "bug-tracker",
)

/**
 * TAM addresses on intranet.tam.ch that change something, send something or end the session. The sign-in
 * page and the hidden browser may not open them. The login itself is not blocked: POST to the school page,
 * /auth/azure, /auth/oidc and the /default/login pages (captcha, SMS) must work.
 */
fun tamActionBlocked(url: String): Boolean {
    val uri = runCatching { URI(url) }.getOrNull() ?: return false
    if (!uri.host.equals(TAM_HOST, ignoreCase = true)) return false
    val path = uri.path.orEmpty().lowercase()
    if (path.startsWith("/auth/")) return false
    if (path.trimEnd('/').endsWith("/logout") || path.contains("/logout/")) return true
    // The login pages (captcha, SMS code) are not actions, whatever they are called.
    if (path.contains("/login/") && !path.contains("get-all-users")) return false
    return BLOCKED_PARTS.any { path.contains(it) }
}

/** The sign-in page may navigate the school's site and identity providers over https. */
fun tamLoginWebViewAllowed(url: String): Boolean {
    val uri = runCatching { URI(url) }.getOrNull() ?: return false
    if (uri.scheme.equals("about", ignoreCase = true)) return true
    return uri.scheme.equals("https", ignoreCase = true) && !uri.host.isNullOrBlank()
}

fun tamWeekMonday(day: LocalDate): LocalDate = day.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))

/** Index of the bracket closing the one at [open] (a `{` or `[`), skipping string contents. */
internal fun matchingBracket(text: String, open: Int): Int? {
    val opener = text[open]
    val closer = if (opener == '{') '}' else ']'
    var depth = 0
    var inString = false
    var quote = '"'
    var index = open
    while (index < text.length) {
        val char = text[index]
        if (inString) {
            if (char == '\\') index += 1 else if (char == quote) inString = false
        } else when (char) {
            '"', '\'' -> { inString = true; quote = char }
            opener -> depth += 1
            closer -> { depth -= 1; if (depth == 0) return index }
        }
        index += 1
    }
    return null
}

/** The JSON text of `<key> = [ … ]` or `{ … }` (or `<key>: …`) after the first match of [marker], or null. */
internal fun jsonAfter(html: String, marker: Regex): String? {
    val found = marker.find(html) ?: return null
    var open = found.range.last + 1
    while (open < html.length && html[open] != '{' && html[open] != '[') {
        if (!html[open].isWhitespace()) return null
        open += 1
    }
    if (open >= html.length) return null
    val close = matchingBracket(html, open) ?: return null
    return html.substring(open, close + 1)
}

internal fun JsonValue.Obj.flexList(key: String): List<String> = when (val value = fields[key]) {
    is JsonValue.Arr -> value.items.mapNotNull { (it as? JsonValue.Str)?.value?.trim()?.takeIf { text -> text.isNotEmpty() } }
    is JsonValue.Str -> listOf(value.value.trim()).filter { it.isNotEmpty() }
    else -> emptyList()
}

private val ISO_DAY = Regex("""\d{4}-\d{2}-\d{2}""")

/** ISO day from a day text: "2026-08-17 00:00:00" or "17.08.2026"; null when it is none. */
internal fun tamIsoDay(raw: String): String? {
    val text = raw.trim()
    ISO_DAY.find(text.take(10))?.let { return it.value }
    val swiss = Regex("""(\d{1,2})\.(\d{1,2})\.(\d{4})""").find(text) ?: return null
    return "${swiss.groupValues[3]}-${swiss.groupValues[2].padStart(2, '0')}-${swiss.groupValues[1].padStart(2, '0')}"
}
