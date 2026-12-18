package ch.fasrv.fanotes.schulnetz

import java.net.URI

/**
 * FORBIDDEN: loginto.php mode 1 or 6 ("Der Zugriff wurde verweigert" / "keine Berechtigung zum Anzeigen dieser Seite",
 * both "Ihre Aktion wurde aufgezeichnet"); the school logs it and signs the session out, the page is not asked for
 * again. REJECTED: mode 8 (browser id), 9 (second factor) or 15 (certificate) "vom System zurückgewiesen".
 */
enum class SessionProblem { NONE, INACTIVITY, IP_REJECTED, LOGIN_WALL, INTERACTIVE, OAUTH_FAILED, FORBIDDEN, REJECTED }

/** [mode] is the loginto.php mode when the URL or the login page's sentence tells it, else empty. */
data class PageClassification(val problem: SessionProblem, val rule: String, val mode: String = "")

data class WebSession(
    val baseUrl: String,
    val phpSessionId: String,
    val id: String,
    val transid: String,
)

private val HEX_VALUE = Regex("""(?i)[a-f0-9]{4,}""")
private val HEX_ID = Regex("""(?i)(?:^|[?&])id=([a-f0-9]{4,})""")
private val HEX_TRANS = Regex("""(?i)(?:^|[?&])transid=([a-f0-9]{4,})""")
private val HREF_ATTRIBUTE = Regex("""(?i)href\s*=\s*["']([^"']+)["']""")
private val HREF_PAGE_ID = Regex("""(?i)(?:^|[?&])pageid=(\d+)""")
private val PAGE_ID_QUERY = Regex("""(?i)(?:^|&)pageid=(\d+)""")
private val PAGE_ID_HTML = Regex("""(?i)pageid=(\d+)""")
private val IP_REJECTED_TEXT = listOf(
    "ihre ip-adresse wurde vom system zurückgewiesen",
    "ihre ip-adresse wurde vom system zurueckgewiesen",
)
private val INACTIVITY_TEXT = listOf(
    "inaktivitätslimit überschritten",
    "inaktivitaetslimit ueberschritten",
)

/**
 * What each loginto.php?mode=N means, from the messages a real schulNetz 5.14.1 shows (mode in the final URL, e.g.
 * loginto.php?&mode=6&lang=de). 2, 4 (a transid it did not accept), 14, 20 and the plain login page (0/3/10/11/12/13/99)
 * are a session that ended: LOGIN_WALL, renewed silently. Mirrors sessionDetail in fanotes-site/schulnetz-logic.mjs.
 */
private val LOGIN_MODES = mapOf(
    "1" to SessionProblem.FORBIDDEN,
    "6" to SessionProblem.FORBIDDEN,
    "5" to SessionProblem.INACTIVITY,
    "7" to SessionProblem.IP_REJECTED,
    "8" to SessionProblem.REJECTED,
    "9" to SessionProblem.REJECTED,
    "15" to SessionProblem.REJECTED,
    "17" to SessionProblem.OAUTH_FAILED,
)

/** The login page's own sentence, most specific first ("Sie wurden abgemeldet" ends several). Only on the login page. */
private val LOGIN_TEXT = listOf(
    Triple("der zugriff wurde verweigert", SessionProblem.FORBIDDEN, "1"),
    Triple("keine berechtigung zum anzeigen dieser seite", SessionProblem.FORBIDDEN, "6"),
    Triple("ihre browser id wurde vom system zurückgewiesen", SessionProblem.REJECTED, "8"),
    Triple("ihr 2. faktor wurde vom system zurückgewiesen", SessionProblem.REJECTED, "9"),
    Triple("kein zertifikat oder haben ein ungültiges zertifikat", SessionProblem.REJECTED, "15"),
    Triple("vorgängig aufgerufene seite nicht identifizieren", SessionProblem.LOGIN_WALL, "4"),
    Triple("login-timeout festgestellt", SessionProblem.LOGIN_WALL, "14"),
    Triple("grafisches bestätigungsfeld falsch eingegeben", SessionProblem.LOGIN_WALL, "11"),
    Triple("sitzung wurde geschlossen", SessionProblem.LOGIN_WALL, "20"),
    Triple("sie wurden abgemeldet", SessionProblem.LOGIN_WALL, "2"),
)

/**
 * Signed-out detection uses the final URL, a missing page id, or the exact
 * inactivity / IP sentences. Menu words and the login form that every
 * schulNetz page carries (Anmelden, Abmelden, loginto.php, mode=5) are not a signal.
 */
fun classifySchulnetzPage(finalUrl: String, html: String): PageClassification {
    val host = runCatching { URI(finalUrl).host }.getOrNull()?.lowercase().orEmpty()
    if (isMicrosoftLoginHost(host)) return PageClassification(SessionProblem.INTERACTIVE, "microsoft-host")
    if (html.contains("ConvergedSignIn")) return PageClassification(SessionProblem.INTERACTIVE, "converged-sign-in")
    if (html.contains("AADSTS50058")) return PageClassification(SessionProblem.INTERACTIVE, "aadsts50058")
    if (Regex("""sErrorCode\\?"?\s*:\s*\\?"?50058""").containsMatchIn(html)) return PageClassification(SessionProblem.INTERACTIVE, "serrorcode-50058")
    if (html.contains("stsErrorCode") && html.contains("50058")) return PageClassification(SessionProblem.INTERACTIVE, "stserrorcode-50058")
    val lowerHtml = html.lowercase()
    val uri = runCatching { URI(finalUrl) }.getOrNull()
    val path = uri?.path?.lowercase().orEmpty()
    val loginPath = path.contains("loginto.php")
    val mode = if (loginPath) queryValue(uri?.rawQuery, "mode")?.trim()?.filter { it.isDigit() }?.take(3).orEmpty() else ""
    if (IP_REJECTED_TEXT.any { lowerHtml.contains(it) }) return PageClassification(SessionProblem.IP_REJECTED, "ip-reject-message", mode.ifEmpty { "7" })
    if (INACTIVITY_TEXT.any { lowerHtml.contains(it) }) return PageClassification(SessionProblem.INACTIVITY, "inactivity-message", mode.ifEmpty { "5" })
    LOGIN_MODES[mode]?.takeIf { loginPath }?.let { return PageClassification(it, "url-mode-$mode", mode) }
    if (loginPath && lowerHtml.contains("login nicht erfolgreich")) {
        return PageClassification(SessionProblem.OAUTH_FAILED, "login-nicht-erfolgreich", mode)
    }
    // The sentence only counts on the login page itself (no page id anywhere), never inside a message on a real page.
    if (loginPath || loginPageShape(uri, html)) {
        LOGIN_TEXT.firstOrNull { lowerHtml.contains(it.first) }?.let { (_, problem, textMode) ->
            return PageClassification(problem, "message-mode-$textMode", mode.ifEmpty { textMode })
        }
    }
    if (loginPath) return PageClassification(SessionProblem.LOGIN_WALL, if (mode.isEmpty()) "url-loginto" else "url-mode-$mode", mode)
    if (missingPageId(uri, html)) return PageClassification(SessionProblem.LOGIN_WALL, "missing-page-id")
    return PageClassification(SessionProblem.NONE, "ok")
}

fun microsoftLoginRequired(url: String, html: String): Boolean =
    classifySchulnetzPage(url, html).problem == SessionProblem.INTERACTIVE

fun sessionProblem(url: String, html: String): SessionProblem = classifySchulnetzPage(url, html).problem

/** Logout and the blocked page ids are never loaded. */
fun isForcedLogoutUrl(url: String): Boolean {
    val lower = url.lowercase()
    return lower.contains("pageid=9999") || lower.contains("action=global_logout") || lower.contains("global_logout")
}

fun sessionProblemText(problem: SessionProblem): String = when (problem) {
    SessionProblem.NONE -> ""
    SessionProblem.IP_REJECTED -> "Schulnetz hat die IP-Adresse abgelehnt. Anmeldung wird erneuert."
    SessionProblem.INACTIVITY -> "Schulnetz-Sitzung abgelaufen. Anmeldung wird erneuert."
    SessionProblem.LOGIN_WALL -> "Schulnetz braucht eine Anmeldung."
    SessionProblem.INTERACTIVE -> "Bei Schulnetz neu anmelden"
    SessionProblem.OAUTH_FAILED -> "OAuth-Handshake fehlgeschlagen."
    SessionProblem.FORBIDDEN -> "Schulnetz hat eine Seite verweigert."
    SessionProblem.REJECTED -> "Schulnetz hat die Anmeldung zurückgewiesen."
}

/** A new Microsoft flow (page 1 without id) is allowed only after a confirmed sign-out, or when no session id exists. */
fun bareOauthAllowed(hasSessionId: Boolean, signedOut: Boolean): Boolean = !hasSessionId || signedOut

fun startPageUrl(baseUrl: String, id: String, transid: String, signedOut: Boolean): String {
    if (bareOauthAllowed(id.isNotBlank() && transid.isNotBlank(), signedOut)) return webLoginUrl(baseUrl)
    return pageUrl(baseUrl, "1", id, transid)
}

data class PageSessionIds(val id: String, val transid: String, val source: String)

data class NavTarget(val pageId: String, val id: String, val transid: String, val href: String)

/**
 * The transid a loaded page printed for its own scheduler calls (`loadStundenplanReal` builds
 * `scheduler_processor.php?...&ansicht=…&id=…&transid=…&pageid=…`). Schulnetz mints a new transid
 * with every page, and the scheduler answers only with that one; a replayed transid returns an
 * empty `<data></data>`. With [pageId], only that page's scheduler call counts.
 */
fun schedulerTransid(html: String, pageId: String? = null): String? {
    val text = html.replace("&amp;", "&").replace("&#38;", "&")
    return Regex("""(?i)ansicht=[a-z]+[^"'<>\s]*?[?&]id=[a-f0-9]{4,}&transid=([a-f0-9]{4,})[^"'<>\s]*?[?&]pageid=(\d+)""")
        .findAll(text)
        .firstOrNull { pageId == null || it.groupValues[2] == pageId }
        ?.groupValues?.get(1)
}

/**
 * id and transid for the next request, from the page that just loaded, the way a browser follows it:
 * the transid the page printed into its scheduler call or its links. The final URL is only a fallback
 * for pages without links, because it carries the transid that was sent, not the fresh one.
 */
fun sessionIdsFromPage(finalUrl: String, html: String): PageSessionIds? {
    val links = navigationTargets(html)
    if (links.isNotEmpty()) {
        val best = links.groupBy { it.id.lowercase() }.maxWithOrNull(
            compareBy<Map.Entry<String, List<NavTarget>>> { entry -> entry.value.map { it.pageId }.distinct().size }.thenBy { it.value.size },
        )
        if (best != null) {
            val sample = best.value.last()
            val scheduler = schedulerTransid(html)
            if (scheduler != null) return PageSessionIds(sample.id, scheduler, "page-scheduler")
            return PageSessionIds(sample.id, sample.transid, "page-links:${best.value.size}")
        }
    }
    val uri = runCatching { URI(finalUrl) }.getOrNull()
    val urlId = queryValue(uri?.rawQuery, "id")?.takeIf { HEX_VALUE.matches(it) }
    val urlTrans = queryValue(uri?.rawQuery, "transid")?.takeIf { HEX_VALUE.matches(it) }
    if (urlId != null && urlTrans != null) return PageSessionIds(urlId, urlTrans, "final-url")
    return null
}

fun navigationTargets(html: String): List<NavTarget> {
    val text = html.replace("&amp;", "&").replace("&#38;", "&")
    return HREF_ATTRIBUTE.findAll(text).mapNotNull { match ->
        val href = match.groupValues[1]
        if (isForcedLogoutUrl(href)) return@mapNotNull null
        val pageId = HREF_PAGE_ID.find(href)?.groupValues?.get(1) ?: return@mapNotNull null
        val id = HEX_ID.find(href)?.groupValues?.get(1) ?: return@mapNotNull null
        val transid = HEX_TRANS.find(href)?.groupValues?.get(1) ?: return@mapNotNull null
        NavTarget(pageId, id, transid, href)
    }.toList()
}

/** Logged-in Start: school landing or page 1, with a session id, and not a login wall. */
fun isLoggedInLanding(url: String, html: String): Boolean {
    if (sessionProblem(url, html) != SessionProblem.NONE) return false
    val parsed = runCatching { URI(url) }.getOrNull() ?: return false
    val host = parsed.host?.lowercase().orEmpty()
    if (!schoolHostAllowed(host)) return false
    val path = (parsed.path ?: "").trimEnd('/').lowercase()
    val page = queryValue(parsed.rawQuery, "pageid")
    val start = path.endsWith("/aksa") || page == null || page == "1"
    if (!start) return false
    if (extractWebSession(url, html, "https://$host/aksa") != null) return true
    return html.contains("pageid=21311", ignoreCase = true) || html.contains("pageid=21111", ignoreCase = true)
}

fun extractWebSession(url: String, html: String, baseUrl: String): WebSession? {
    val id = firstHex(url, html, HEX_ID) ?: return null
    val transid = firstHex(url, html, HEX_TRANS) ?: return null
    val php = Regex("""PHPSESSID=([A-Za-z0-9]+)""").find(html)?.groupValues?.get(1).orEmpty()
    return WebSession(baseUrl.trimEnd('/'), php, id, transid)
}

fun freshTransid(html: String, fallback: String): String =
    HEX_TRANS.find(html)?.groupValues?.get(1) ?: fallback

fun pageUrl(baseUrl: String, pageId: String, id: String, transid: String, extra: String = ""): String {
    val tail = if (extra.isBlank()) "" else "&$extra"
    return "${baseUrl.trimEnd('/')}/index.php?pageid=$pageId&id=$id&transid=$transid$tail"
}

/**
 * The Schülerplan data request, in the page's own parameter order.
 * `minDate`/`maxDate` are the visible week (`max` is the following Monday). `timeshift` is the JS timezone offset.
 */
fun schedulerUrl(baseUrl: String, id: String, transid: String, today: String, minDate: String, maxDate: String): String =
    schedulerDataUrl(baseUrl, "22202", "schueleransicht", id, transid, today, minDate, maxDate, "")

/** Prüfungsplan loads the class overview, not the student week view. */
fun examSchedulerUrl(baseUrl: String, id: String, transid: String, today: String, minDate: String, maxDate: String): String =
    schedulerDataUrl(baseUrl, "21312", "klassenuebersicht", id, transid, today, minDate, maxDate, "showOnlyThisClass=-1")

fun schedulerDataUrl(
    baseUrl: String,
    pageId: String,
    ansicht: String,
    id: String,
    transid: String,
    today: String,
    minDate: String,
    maxDate: String,
    extra: String,
): String {
    val shift = zurichTimeshift(today)
    val middle = if (extra.isBlank()) "" else "&$extra"
    return "${baseUrl.trimEnd('/')}/scheduler_processor.php?view=week&curr_date=$today&min_date=$minDate&max_date=$maxDate&ansicht=$ansicht$middle&id=$id&transid=$transid&pageid=$pageId&timeshift=$shift"
}

fun weekBounds(day: java.time.LocalDate): Pair<java.time.LocalDate, java.time.LocalDate> {
    val monday = day.with(java.time.temporal.TemporalAdjusters.previousOrSame(java.time.DayOfWeek.MONDAY))
    return monday to monday.plusDays(7)
}

private fun zurichTimeshift(day: String): Int {
    val date = runCatching { java.time.LocalDate.parse(day) }.getOrNull() ?: return -60
    val zone = java.time.ZoneId.of("Europe/Zurich")
    val offsetMinutes = zone.rules.getOffset(date.atStartOfDay(zone).toInstant()).totalSeconds / 60
    return -offsetMinutes
}

/** A fully built scheduler data URL from the page. Raster backgrounds (`action=raster`) are not data. */
fun findSchedulerUrl(html: String, baseUrl: String): String? {
    val raw = Regex("""scheduler_processor\.php\?[^"'\\\s<>]+""").findAll(html).map { it.value }
        .firstOrNull { !it.contains("action=raster") && it.contains("view=") && !it.contains("\"+") && !it.contains("'+") }
        ?: return null
    val absolute = absoluteSchoolUrl(baseUrl, raw)
    if (isForcedLogoutUrl(absolute) || !webReadAllowed(absolute)) return null
    return absolute
}

/** Microsoft hosts whose cookies let a later login skip the password. PHPSESSID is never one of them. */
val SSO_COOKIE_URLS = listOf(
    "https://login.microsoftonline.com/",
    "https://login.microsoft.com/",
    "https://login.live.com/",
    "https://login.windows.net/",
)

fun stripPhpSession(cookieHeader: String): String =
    cookieHeader.split(';').map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("PHPSESSID=", ignoreCase = true) }.joinToString("; ")

/** Href for [pageId] taken from a page that is already open. Logout links are ignored. */
fun linkedPageUrl(html: String, pageId: String, baseUrl: String, sessionId: String = ""): String? {
    if (!pageId.matches(Regex("""\d+"""))) return null
    // The last plain link to that page; bookmark, filter or action links next to it are never followed.
    return navigationTargets(html)
        .filter { it.pageId == pageId && (sessionId.isBlank() || it.id.equals(sessionId, true)) }
        .map { absoluteSchoolUrl(baseUrl, it.href) }
        .lastOrNull { webReadAllowed(it) }
}

/** Cookie values, OAuth codes, bearer tokens, and session ids are removed before anything is logged. */
/** Keys ending in "id" whose values are no secret and help reading a log: Schulnetz page numbers and icon names. */
private val PLAIN_ID_KEYS = setOf("pageid", "symbolid")

fun redactSchulnetzSecrets(value: String): String {
    var text = value
    text = Regex("""(?i)(Cookie\s*:\s*)([^\r\n]+)""").replace(text) { match ->
        val names = cookieNames(match.groupValues[2])
        "${match.groupValues[1]}names=${names.joinToString(",")}"
    }
    text = Regex("""(?i)([?&#\s]|^)(code|flowToken|access_token|refresh_token|id_token|client_secret|sFT|canary|buid|fpc|esctx)=([^&\s#"'<>]+)""")
        .replace(text) { "${it.groupValues[1]}${it.groupValues[2]}=[redacted]" }
    text = Regex("""(?i)"(flowToken|access_token|refresh_token|id_token|client_secret|code|sFT|canary|buid|fpc|esctx)"\s*:\s*"[^"]*"""")
        .replace(text) { "\"${it.groupValues[1]}\":\"[redacted]\"" }
    text = Regex("""(?i)\b(PHPSESSID|ESTSAUTH[A-Z0-9]*|SignInStateCookie|esctx|buid|fpc|x-ms-RefreshTokenCredential)=([^;\s,]+)""")
        .replace(text) { "${it.groupValues[1]}=[redacted]" }
    // Session ids under any name ("id=", "transid=", "previousId=", "newId=", "sessionId="); only known harmless keys keep their value.
    text = Regex("""(?i)\b([A-Za-z_]*?)(transid|id)=([^&\s#"'<>]+)""").replace(text) { match ->
        val key = match.groupValues[1] + match.groupValues[2]
        if (key.lowercase() in PLAIN_ID_KEYS) match.value else "$key=[redacted]"
    }
    // Scheme and credential are two words ("Bearer <token>", "Basic <credentials>"): a one-word match left the secret behind.
    text = Regex("""(?i)((?:Proxy-)?Authorization\s*:\s*)(?:(?:Bearer|Basic|Digest|Negotiate|NTLM|Token)\s+)?\S+""").replace(text) { "${it.groupValues[1]}[redacted]" }
    text = Regex("""(?i)\bBearer\s+\S+""").replace(text, "Bearer [redacted]")
    return text
}

fun cookieNames(header: String): List<String> =
    header.split(';').mapNotNull { part ->
        val name = part.trim().substringBefore('=').trim()
        if (name.isEmpty() || name.equals("path", true) || name.equals("expires", true) || name.equals("secure", true) || name.equals("httponly", true) || name.equals("samesite", true) || name.equals("domain", true) || name.equals("max-age", true)) {
            null
        } else {
            name
        }
    }

/** An HTML page without any page id in its URL or body: the login page, wherever it was loaded from. */
private fun loginPageShape(uri: URI?, html: String): Boolean {
    if (PAGE_ID_QUERY.containsMatchIn(uri?.rawQuery.orEmpty())) return false
    if (PAGE_ID_HTML.containsMatchIn(html.replace("&amp;", "&"))) return false
    val lower = html.lowercase()
    return lower.contains("<html") || lower.contains("<body") || lower.contains("<main")
}

private fun missingPageId(uri: URI?, html: String): Boolean {
    if (uri == null) return false
    val host = uri.host?.lowercase().orEmpty()
    val school = schoolHostAllowed(host)
    if (!school) return false
    if (PAGE_ID_QUERY.containsMatchIn(uri.rawQuery.orEmpty())) return false
    val text = html.replace("&amp;", "&")
    if (PAGE_ID_HTML.containsMatchIn(text)) return false
    val lower = html.lowercase()
    return lower.contains("<html") || lower.contains("<body") || lower.contains("<main")
}

private fun absoluteSchoolUrl(baseUrl: String, href: String): String {
    val trimmed = href.trim()
    if (trimmed.startsWith("https://")) return trimmed
    // A school page never gets to downgrade a link to plain http.
    if (trimmed.startsWith("http://")) return "https://" + trimmed.removePrefix("http://")
    val base = runCatching { URI(baseUrl) }.getOrNull()
    val origin = if (base?.host.isNullOrBlank()) baseUrl.trimEnd('/') else "https://${base.host}"
    val prefix = (base?.path ?: "").trimEnd('/')
    return when {
        trimmed.startsWith("/") -> origin + trimmed
        prefix.isNotEmpty() -> "$origin$prefix/${trimmed.trimStart('/')}"
        else -> "${baseUrl.trimEnd('/')}/${trimmed.trimStart('/')}"
    }
}

private fun firstHex(url: String, html: String, pattern: Regex): String? {
    val htmlText = html.replace("&amp;", "&")
    return pattern.find(url)?.groupValues?.get(1) ?: pattern.find(htmlText)?.groupValues?.get(1)
}

private fun queryValue(query: String?, name: String): String? {
    if (query.isNullOrBlank()) return null
    return query.split('&').firstNotNullOfOrNull { part ->
        val cut = part.indexOf('=')
        if (cut <= 0) null else if (part.substring(0, cut).equals(name, true)) part.substring(cut + 1) else null
    }
}
