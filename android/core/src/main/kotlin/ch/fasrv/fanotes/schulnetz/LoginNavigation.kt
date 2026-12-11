package ch.fasrv.fanotes.schulnetz

import java.net.URI

/*
 * Navigation rules of the VISIBLE sign-in WebView only (SchulnetzLoginActivity).
 *
 * Schulnetz hosts keep exactly the read-only rules of [loginWebViewAllowed]. What is wider here is the
 * identity-provider side: a real Entra sign-in can pass through MFA registration ("More information
 * required"), password reset, Seamless SSO, the Microsoft account pages and a federated IdP of the
 * school. None of this widens the headless reader, the server poller or [schulnetzCallAllowed]:
 * those keep using [isMicrosoftLoginHost].
 */

enum class LoginNavKind { SCHOOL, IDENTITY, FEDERATED, APP_LINK, BLOCKED }

/**
 * One decision about a navigation in the visible sign-in. [host] and [path] are already safe for the log
 * (no query, no fragment, ids and names masked); [reason] is a short token.
 */
data class LoginNavDecision(
    val allowed: Boolean,
    val kind: LoginNavKind,
    val reason: String,
    val host: String,
    val path: String,
    /** A host first reached from an identity page: the caller remembers it for the rest of this sign-in. */
    val admitsHost: String? = null,
)

/** Exact Microsoft identity hosts the visible sign-in may show (sign-in, MFA set-up, password reset, account). */
private val IDENTITY_EXACT_HOSTS = setOf(
    "login.microsoftonline.com",
    "login.microsoft.com",
    "login.live.com",
    "login.windows.net",
    "account.live.com",
    "signup.live.com",
    "account.microsoft.com",
    "myaccount.microsoft.com",
    "mysignins.microsoft.com",
    "mysecurityinfo.microsoft.com",
    "aka.ms",
    "go.microsoft.com",
    "account.activedirectory.windowsazure.com",
    "enterpriseregistration.windows.net",
)

/** Microsoft identity domains: every https host below them belongs to the sign-in. */
private val IDENTITY_HOST_SUFFIXES = listOf(
    ".microsoftonline.com", // login., passwordreset., device., autologon., *.login.
    ".microsoftonline-p.com",
    ".microsoftazuread-sso.com", // Seamless SSO (autologon.)
    ".login.windows.net",
    ".msauth.net",
    ".msftauth.net",
    ".msauthimages.net",
    ".msidentity.com",
    ".activedirectory.windowsazure.com",
)

/** Schemes that are never handed to another app, even from an identity page. */
private val NEVER_EXTERNAL_SCHEMES = setOf("file", "content", "javascript", "data", "about", "blob", "filesystem", "http", "https", "ws", "wss")

/**
 * A Microsoft identity host for the visible sign-in. Wider than [isMicrosoftLoginHost] (which the
 * headless reader, the bridge and [schulnetzCallAllowed] keep using).
 */
fun isIdentityProviderHost(host: String): Boolean {
    val value = host.lowercase().trim().removeSuffix(".")
    if (value.isEmpty() || isIpLiteral(value)) return false
    if (isMicrosoftLoginHost(value)) return true
    if (value in IDENTITY_EXACT_HOSTS) return true
    return IDENTITY_HOST_SUFFIXES.any { suffix -> value.endsWith(suffix) && value.length > suffix.length }
}

/**
 * Decides one navigation of the visible sign-in.
 *
 * - [sourceUrl]: the page the WebView shows when the navigation starts (`WebView.url`).
 * - [federatedHosts]: hosts admitted earlier in this sign-in because an identity page led there.
 * - [mainFrame]: sub-frames never get an app hand-off and never admit a new host.
 * - [chainUrls]: the main-frame targets the caller allowed since the chain began (it starts again at every
 *   Schulnetz page). On a server redirect chain Schulnetz -> Microsoft -> school IdP the WebView still shows
 *   Schulnetz while the IdP is asked for, so [sourceUrl] alone would miss that Microsoft came before.
 */
fun loginNavigationDecision(
    url: String,
    schulnetzBase: String,
    sourceUrl: String?,
    federatedHosts: Set<String> = emptySet(),
    mainFrame: Boolean = true,
    chainUrls: List<String> = emptyList(),
): LoginNavDecision {
    val parsed = runCatching { URI(url) }.getOrNull()
    val scheme = (parsed?.scheme ?: url.substringBefore(':', "")).lowercase()
    val host = parsed?.host?.lowercase()?.removeSuffix(".").orEmpty()
    val path = loginLogPath(url)
    val fromIdentity = sourceIsIdentity(sourceUrl, federatedHosts) || chainUrls.any { sourceIsIdentity(it, federatedHosts) }
    if (scheme != "https" && scheme != "http") {
        if (scheme.isEmpty() || scheme in NEVER_EXTERNAL_SCHEMES || !scheme.matches(Regex("^[a-z][a-z0-9+.-]{0,30}$"))) {
            return LoginNavDecision(false, LoginNavKind.BLOCKED, "scheme", safeHost(host), path)
        }
        // Microsoft Authenticator and other sign-in apps (intent://, msauth://, ...), only from an identity page.
        if (mainFrame && fromIdentity) return LoginNavDecision(true, LoginNavKind.APP_LINK, "app-link:$scheme", safeHost(host), "-")
        return LoginNavDecision(false, LoginNavKind.BLOCKED, "app-link-not-from-identity:$scheme", safeHost(host), "-")
    }
    if (parsed == null || host.isEmpty()) return LoginNavDecision(false, LoginNavKind.BLOCKED, "unparsable", "-", path)
    if (scheme != "https") return LoginNavDecision(false, LoginNavKind.BLOCKED, "insecure", safeHost(host), path)
    if (isIpLiteral(host)) return LoginNavDecision(false, LoginNavKind.BLOCKED, "ip-literal", "ip", path)
    // Schulnetz: exactly the read-only rules the sign-in always had.
    if (schoolHostAllowed(host)) {
        val allowed = loginWebViewAllowed(url, schulnetzBase)
        return LoginNavDecision(allowed, if (allowed) LoginNavKind.SCHOOL else LoginNavKind.BLOCKED, if (allowed) "schulnetz" else "schulnetz-read-only", host, path)
    }
    if (looksLikeSchoolHost(host)) return LoginNavDecision(false, LoginNavKind.BLOCKED, "lookalike-school-host", host, path)
    if (isIdentityProviderHost(host)) return LoginNavDecision(true, LoginNavKind.IDENTITY, "identity", host, path)
    if (looksLikeMicrosoftHost(host)) return LoginNavDecision(false, LoginNavKind.BLOCKED, "lookalike-identity-host", host, path)
    if (federatedHosts.any { admitted -> host == admitted || host.endsWith(".$admitted") }) {
        return LoginNavDecision(true, LoginNavKind.FEDERATED, "federated", host, path)
    }
    // The school's own IdP (ADFS, edulog, a canton login): reached from a Microsoft or federated page.
    if (mainFrame && fromIdentity) return LoginNavDecision(true, LoginNavKind.FEDERATED, "federated-new", host, path, admitsHost = host)
    return LoginNavDecision(false, LoginNavKind.BLOCKED, "not-identity", host, path)
}

/** TAM keeps its own rule; this only gives it the same loggable decision. */
fun tamLoginNavigationDecision(url: String): LoginNavDecision {
    val host = runCatching { URI(url).host }.getOrNull()?.lowercase().orEmpty()
    val allowed = tamLoginWebViewAllowed(url)
    return LoginNavDecision(allowed, if (allowed) LoginNavKind.SCHOOL else LoginNavKind.BLOCKED, if (allowed) "tam" else "tam-rule", safeHost(host), loginLogPath(url))
}

private fun sourceIsIdentity(sourceUrl: String?, federatedHosts: Set<String>): Boolean {
    val host = runCatching { URI(sourceUrl ?: return false).host }.getOrNull()?.lowercase()?.removeSuffix(".") ?: return false
    if (host.isEmpty() || isIpLiteral(host)) return false
    if (runCatching { URI(sourceUrl).scheme }.getOrNull()?.equals("https", true) != true) return false
    return isIdentityProviderHost(host) || federatedHosts.any { host == it || host.endsWith(".$it") }
}

/** A host that names Schulnetz but is not one: never admitted as an identity provider. */
private fun looksLikeSchoolHost(host: String): Boolean = host.contains("schulnetz")

/** A host that names a Microsoft sign-in domain but is none of them: never admitted as a federated IdP. */
private fun looksLikeMicrosoftHost(host: String): Boolean =
    listOf("microsoftonline", "msauth", "msftauth", "windowsazure", "login.microsoft", "login.live", "azuread").any { host.contains(it) }

private fun safeHost(host: String): String = when {
    host.isEmpty() -> "-"
    isIpLiteral(host) -> "ip"
    else -> host.take(80)
}

private val GUID = Regex("""(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$""")
private val LONG_TOKEN = Regex("""^[A-Za-z0-9_~%-]{20,}$""")
private val HEXISH = Regex("""(?i)^[0-9a-f]{8,}$""")
private val SAFE_SEGMENT = Regex("""^[A-Za-z0-9._~-]{1,40}$""")

/**
 * The path of [url] for the log: no query, no fragment, no user info. Tenant GUIDs, long tokens,
 * anything with an @ or a dot-separated name and unusual characters are masked, so no account name
 * or token can reach the shared log.
 */
fun loginLogPath(url: String): String {
    val raw = runCatching { URI(url).rawPath }.getOrNull()
        ?: url.substringBefore('?').substringBefore('#').substringAfter("://", "").substringAfter('/', "").let { "/$it" }
    if (raw.isNullOrEmpty()) return "/"
    val segments = raw.split('/').map { segment ->
        when {
            segment.isEmpty() -> segment
            GUID.matches(segment) -> "<tenant>"
            segment.contains('@') || segment.contains("%40") -> "<user>"
            HEXISH.matches(segment) -> "<id>"
            LONG_TOKEN.matches(segment) && segment.any(Char::isDigit) -> "<id>"
            // first.last style folders (a personal page) are names, not routes.
            Regex("""^[a-z]+\.[a-z]+$""").matches(segment) && !segment.contains(".php") && !segment.contains(".htm") && !segment.contains(".aspx") && !segment.contains(".srf") -> "<name>"
            !SAFE_SEGMENT.matches(segment) -> "<x>"
            else -> segment
        }
    }
    return segments.joinToString("/").ifEmpty { "/" }.take(120)
}

/**
 * A console error line for the log: the message without URLs, e-mail addresses, quoted strings or
 * long numbers, cut short. Only the error class and shape stay ("TypeError: x is not a function").
 */
fun sanitizeConsoleMessage(message: String): String {
    var text = message.replace(Regex("""https?://[^\s"'<>)]+""")) { match ->
        val host = runCatching { URI(match.value).host }.getOrNull().orEmpty()
        "<url:${safeHost(host.lowercase())}${loginLogPath(match.value)}>"
    }
    text = text.replace(Regex(""""[^"]*"|'[^']*'|`[^`]*`"""), "<s>")
    text = text.replace(Regex("""[^\s@]+@[^\s@]+"""), "<user>")
    text = text.replace(Regex("""\d{4,}"""), "<n>")
    text = text.replace(Regex("""[A-Za-z0-9_-]{24,}"""), "<id>")
    return text.replace(Regex("""\s+"""), " ").trim().take(140)
}

/** Source of a console message for the log: host and path only. */
fun consoleSourceForLog(sourceId: String?): String {
    val value = sourceId.orEmpty()
    if (value.isBlank()) return "-"
    val host = runCatching { URI(value).host }.getOrNull()?.lowercase().orEmpty()
    return safeHost(host) + loginLogPath(value)
}

/**
 * The visible-content probe of the sign-in page: `readyState,textLength,visibleElements,elements,width,height`.
 * Numbers only: no page text reaches the app.
 */
const val LOGIN_CONTENT_PROBE_JS = """(function(){try{var b=document.body;if(!b)return document.readyState+',0,0,0,'+window.innerWidth+','+window.innerHeight;var t=((b.innerText||'').trim()).length;var all=b.getElementsByTagName('*');var v=0;for(var i=0;i<all.length&&i<4000;i++){var e=all[i];var r=e.getBoundingClientRect();if(r.width>4&&r.height>4&&r.bottom>0&&r.right>0){var s=window.getComputedStyle(e);if(s.visibility!=='hidden'&&s.display!=='none'&&s.opacity!=='0')v++;}}return document.readyState+','+t+','+v+','+all.length+','+window.innerWidth+','+window.innerHeight;}catch(x){return 'error';}})()"""

data class LoginContentProbe(
    val readyState: String,
    val textLength: Int,
    val visibleElements: Int,
    val elements: Int,
    val width: Int,
    val height: Int,
) {
    /** Nothing a person could read or press: the "white page" the user sees. */
    val blank: Boolean get() = textLength == 0 || width <= 0 || height <= 0

    fun forLog(): String = "ready=$readyState text=$textLength visible=$visibleElements elements=$elements viewport=${width}x$height blank=$blank"
}

/** Parses the probe answer ([LOGIN_CONTENT_PROBE_JS], as returned by evaluateJavascript, possibly quoted). */
fun parseLoginContentProbe(raw: String?): LoginContentProbe? {
    val text = raw?.trim()?.trim('"').orEmpty()
    val parts = text.split(',')
    if (parts.size != 6) return null
    val numbers = parts.drop(1).map { it.trim().toIntOrNull() ?: return null }
    val ready = parts[0].trim().takeIf { it.matches(Regex("^[a-z]{1,16}$")) } ?: return null
    return LoginContentProbe(ready, numbers[0], numbers[1], numbers[2], numbers[3], numbers[4])
}

/**
 * The user agent of the visible sign-in in compatibility mode: what Chrome on Android itself sends today (reduced form,
 * "Android 10; K"), with the major version of the installed WebView. A two-year-old fixed version next
 * to the WebView's real client hints is exactly what identity providers' scripts may refuse.
 * Without a readable WebView version it falls back to [SCHULNETZ_USER_AGENT].
 */
fun modernLoginUserAgent(webViewDefaultAgent: String): String {
    val major = Regex("""Chrome/(\d{2,4})\.""").find(webViewDefaultAgent)?.groupValues?.get(1)?.toIntOrNull()
        ?: return SCHULNETZ_USER_AGENT
    if (major < 100) return SCHULNETZ_USER_AGENT
    return "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/$major.0.0.0 Mobile Safari/537.36"
}
