package ch.fasrv.fanotes.schulnetz

import java.net.URI
import java.security.SecureRandom

/**
 * Companion never enrols, never confirms a grade, and never files an absence.
 * Allowed calls are GET reads plus the OAuth token exchange and refresh.
 */
private val REST_GET = setOf(
    "/rest/v1/me",
    "/rest/v1/me/grades",
    "/rest/v1/me/events",
    "/rest/v1/me/exams",
    "/rest/v1/me/absences",
    "/rest/v1/me/absencenotices",
    "/rest/v1/me/vacations",
    "/rest/v1/me/notes/homework",
    "/rest/v1/me/notes/objectives",
    "/rest/v1/me/notifications/push",
    "/rest/v1/me/notifications/topics",
    "/rest/v1/me/courses",
    "/rest/v1/me/certificates/grades",
    "/rest/v1/me/lateness",
    "/rest/v1/config/settings",
    "/rest/v1/config/lists/absencenoticestatus",
)

/**
 * Pages a read may open (index.php?pageid=…), all from the student-role page map of a real schulNetz 5.14.1 crawl.
 * The Agenda (21200), the timetable views (22206) and the exports (1000/1001/1012) were allowed but never read; an
 * export without its form state is an HTTP 500. The server has the same list plus the iCal download (22250).
 */
private val READ_PAGE_IDS = setOf("1", "21311", "21111", "21411", "22202", "21312")

/**
 * The only query parameters a read sends to index.php. Table links carry more (numRows, sRow, sort, ffN, tblName,
 * …_active, …_type, vc, export_all): schulNetz saves those as the user's table preferences, so they are never sent.
 */
private val READ_PARAMS = setOf("pageid", "id", "transid")

private val BLOCKED_PAGE_IDS = setOf("23118", "23100", "23104", "23102", "23182", "23150", "23156", "9999")

private val EXACT_SCHOOL_HOSTS = setOf("www.schulnetz-ag.ch", "schulnetz-ag.ch", "schulnetz.web.app")
private val SCHOOL_HOST_SUFFIXES = listOf(".schulnetz-ag.ch", ".schulnetz.ch", ".schulnetz.com")

fun isIpLiteral(host: String): Boolean {
    val value = host.trim().removePrefix("[").removeSuffix("]").lowercase()
    if (value.isEmpty()) return false
    if (value.contains(':')) return value.all { it.isDigit() || it == ':' || it in 'a'..'f' || it == '.' }
    val parts = value.split('.')
    return parts.size == 4 && parts.all { part ->
        part.isNotEmpty() && part.length <= 3 && part.all(Char::isDigit) && (part.toIntOrNull() ?: 256) in 0..255
    }
}

fun schoolHostAllowed(host: String): Boolean {
    val name = host.lowercase().trim().removeSuffix(".")
    if (name.isEmpty() || isIpLiteral(name)) return false
    if (name in EXACT_SCHOOL_HOSTS) return true
    return SCHOOL_HOST_SUFFIXES.any { suffix -> name.endsWith(suffix) && name.length > suffix.length }
}

fun newBridgeNonce(): String {
    val bytes = ByteArray(16)
    SecureRandom().nextBytes(bytes)
    return bytes.joinToString("") { "%02x".format(it) }
}

/**
 * Bridge calls are accepted only for this load's nonce and a school or Microsoft login page. A TAM
 * connection's browser ([tam]) also accepts https intranet.tam.ch pages that are no action, and the identity
 * hosts its sign-in stored; the default keeps Schulnetz exactly as it was.
 */
fun bridgeCallAllowed(presented: String, expected: String, pageUrl: String, tam: Boolean = false, identityHosts: Set<String> = emptySet()): Boolean {
    if (presented.isEmpty() || presented != expected) return false
    val uri = runCatching { URI(pageUrl) }.getOrNull()
    val host = uri?.host?.lowercase().orEmpty()
    if (schoolHostAllowed(host) || isMicrosoftLoginHost(host)) return true
    if (!tam || uri == null || !uri.scheme.equals("https", ignoreCase = true)) return false
    if (host == TAM_HOST) return !tamActionBlocked(pageUrl)
    return tamIdentityHostAllowed(host, identityHosts)
}

fun schulnetzActionBlocked(url: String): Boolean {
    val parsed = runCatching { URI(url) }.getOrNull() ?: return false
    val path = (parsed.rawPath ?: "").lowercase()
    val query = (parsed.rawQuery ?: "").lowercase()
    return containsBlocked("$path?$query") || isForcedLogoutUrl(url)
}

fun schulnetzCallAllowed(method: String, url: String, body: String? = null): Boolean {
    val verb = method.trim().uppercase()
    if (verb !in setOf("GET", "HEAD", "POST")) return false
    val parsed = runCatching { URI(url) }.getOrNull() ?: return false
    if (!parsed.scheme.equals("https", true)) return false
    val host = parsed.host?.lowercase().orEmpty()
    if (isIpLiteral(host)) return false
    if (isMicrosoftLoginHost(host)) {
        val path = (parsed.rawPath ?: "").lowercase()
        return verb == "POST" && hiddenAuthPostAllowed(parsed.host, path, body)
    }
    if (!schoolHostAllowed(host)) return false
    val path = (parsed.rawPath ?: "").lowercase()
    val query = (parsed.rawQuery ?: "").lowercase()
    val blob = "$path?$query"
    if (containsBlocked(blob) || containsBlocked(body?.lowercase().orEmpty())) return false
    if (path.endsWith("/authorize.php")) return false
    if (verb == "POST") return tokenPostAllowed(path, body) || hiddenAuthPostAllowed(parsed.host, path, body)
    if (path.endsWith("/loginto.php") || path.endsWith("/token.php")) return !query.contains("action=")
    restPath(path)?.let { rest ->
        return rest in REST_GET
    }
    if (path.endsWith("/index.php")) return readPage(query)
    if (path.endsWith("/scheduler_processor.php")) {
        if (query.contains("action=")) return false
        return query.contains("pageid=22202") || query.contains("pageid=21312") || query.contains("ansicht=schueleransicht") || query.contains("ansicht=klassenuebersicht")
    }
    if (verb == "GET" && path.endsWith(".ics") && !query.contains("action=")) return true
    return false
}

fun loginWebViewAllowed(url: String, schulnetzHost: String): Boolean {
    val parsed = runCatching { URI(url) }.getOrNull() ?: return false
    val scheme = parsed.scheme?.lowercase().orEmpty()
    if (scheme != "https") return false
    val path = (parsed.rawPath ?: "").lowercase()
    if (path.endsWith("/authorize.php")) return false
    val host = parsed.host?.lowercase().orEmpty()
    if (isIpLiteral(host)) return false
    if (isMicrosoftLoginHost(host)) return true
    if (!schoolHostAllowed(host)) return false
    val blob = "${path}?${parsed.rawQuery.orEmpty()}".lowercase()
    if (containsBlocked(blob)) return false
    val trimmed = path.trimEnd('/')
    val basePath = if (schulnetzHost.startsWith("http")) {
        runCatching { URI(schulnetzHost).rawPath }.getOrNull().orEmpty().trimEnd('/').lowercase()
    } else {
        ""
    }
    if (trimmed == "/aksa" || (basePath.isNotEmpty() && trimmed == basePath)) return true
    return schulnetzCallAllowed("GET", url)
}

/** GET of a logged-in page or the bare school landing. Never authorize.php. */
fun webReadAllowed(url: String): Boolean {
    val parsed = runCatching { URI(url) }.getOrNull() ?: return false
    if (!parsed.scheme.equals("https", true)) return false
    val host = parsed.host?.lowercase().orEmpty()
    if (isIpLiteral(host) || !schoolHostAllowed(host)) return false
    val path = (parsed.rawPath ?: "").lowercase()
    val blob = "$path?${parsed.rawQuery.orEmpty()}".lowercase()
    if (containsBlocked(blob) || path.endsWith("/authorize.php")) return false
    val trimmed = path.trimEnd('/')
    if (trimmed.endsWith("/aksa") || trimmed == "") return true
    return schulnetzCallAllowed("GET", url)
}

/** AKSA's Entra app rejects the mobile client redirect, so the website session is the login. */
fun usesWebsiteSession(baseUrl: String): Boolean {
    val host = runCatching { URI(baseUrl.trim()).host }.getOrNull()?.lowercase().orEmpty()
    return host == "schulnetz-ag.ch" || host.endsWith(".schulnetz-ag.ch")
}

fun webLoginUrl(baseUrl: String): String = baseUrl.trimEnd('/') + "/index.php?pageid=1"

private fun hiddenAuthPostAllowed(host: String?, path: String, body: String?): Boolean {
    val form = body?.lowercase().orEmpty()
    if (form.contains("passwort") || form.contains("password=") || form.contains("passwd")) return false
    if (!form.contains("code=") && !form.contains("id_token=") && !form.contains("session_state=")) return false
    val value = host?.lowercase().orEmpty()
    if (isMicrosoftLoginHost(value)) return true
    return path.endsWith("/index.php") || path.endsWith("/aksa") || path.endsWith("/")
}

fun isMicrosoftLoginHost(host: String): Boolean {
    val value = host.lowercase()
    return value == "login.microsoftonline.com" ||
        value == "login.microsoft.com" ||
        value == "login.live.com" ||
        value == "login.windows.net" ||
        value.endsWith(".login.microsoftonline.com") ||
        value.endsWith(".login.windows.net") ||
        value.endsWith(".msidentity.com") ||
        value.endsWith(".msauth.net") ||
        value.endsWith(".msftauth.net")
}

/**
 * Whether two stored school addresses name the same school: a leading www., double and trailing slashes, index.php
 * and letter case do not count. The server compares the same way (sameSchool in schulnetz-logic.mjs). For comparing
 * only: requests go to the address the user signed in to.
 */
fun sameSchool(a: String, b: String): Boolean = schoolKey(a) == schoolKey(b)

private fun schoolKey(address: String): String = address.lowercase()
    .replace(Regex("^(https?://)www\\."), "$1")
    .replace(Regex("(?<!:)/{2,}"), "/").replace(Regex("/index\\.php(?=/|$)"), "").trimEnd('/')

/** HTTPS Schulnetz host. Rejects arbitrary bases so a linked account cannot retarget the poller. */
fun normalizeSchoolBase(baseUrl: String): String? {
    val parsed = runCatching { URI(baseUrl.trim()) }.getOrNull() ?: return null
    if (!parsed.scheme.equals("https", true)) return null
    if (!parsed.userInfo.isNullOrBlank()) return null
    val host = parsed.host?.lowercase() ?: return null
    if (!host.matches(Regex("^[a-z0-9.-]+$")) || !schoolHostAllowed(host)) return null
    val path = (parsed.rawPath ?: "").trimEnd('/')
    return "https://$host$path"
}

private fun tokenPostAllowed(path: String, body: String?): Boolean {
    if (!path.endsWith("/token.php")) return false
    val form = body?.lowercase().orEmpty()
    if (form.contains("passwort") || form.contains("loginhash") || form.contains("eschool")) return false
    val grant = form.split('&').firstNotNullOfOrNull { part ->
        val cut = part.indexOf('=')
        if (cut <= 0) null else if (part.substring(0, cut) == "grant_type") part.substring(cut + 1) else null
    } ?: return false
    return grant == "authorization_code" || grant == "refresh_token"
}

private fun readPage(query: String): Boolean {
    if (query.contains("action=")) return false
    val parts = query.split('&').filter { it.isNotEmpty() }
    val pageId = parts.firstNotNullOfOrNull { part ->
        if (part.startsWith("pageid=")) part.substringAfter('=') else null
    } ?: return false
    if (pageId !in READ_PAGE_IDS) return false
    // Decoded names, as the server reads them ("%73Row" is sRow). PHP keeps the last of repeated names.
    val names = parts.map { part -> runCatching { java.net.URLDecoder.decode(part.substringBefore('='), "UTF-8") }.getOrNull()?.trim()?.lowercase() }
    return names.all { it != null && it in READ_PARAMS } && names.count { it == "pageid" } == 1
}

private fun restPath(path: String): String? {
    val index = path.indexOf("/rest/v1/")
    if (index < 0) return null
    return path.substring(index).trimEnd('/')
}

private fun containsBlocked(value: String): Boolean {
    if (value.isEmpty()) return false
    // A GET of an Agenda type link (eventtype=…) flips a stored preference. Only agendaToggleAllowed may send one.
    if (mentionsEventType(value)) return true
    if (value.contains("eschool") || value.contains("e-school") || value.contains("e_school")) return true
    if (value.contains("notifications/token")) return true
    if (value.contains("isalreadyconfirmed")) return true
    if (value.contains("bestaetigen") || value.contains("best%c3%a4tigen") || value.contains("bestätigen")) return true
    if (value.contains("action=confirm") || value.contains("action=global_logout")) return true
    if (value.contains("gradeconfirm") || value.contains("/enroll")) return true
    for (pageId in BLOCKED_PAGE_IDS) {
        if (value.contains("pageid=$pageId")) return true
    }
    return false
}
