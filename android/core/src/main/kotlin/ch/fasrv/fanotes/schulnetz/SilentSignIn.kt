package ch.fasrv.fanotes.schulnetz

import java.net.URI

/*
 * Signing in again without the user. The Schulnetz session ends after a while; the phone then opens
 * Schulnetz's start page in its hidden WebView, which runs the same Microsoft SSO redirect chain the
 * visible sign-in page runs, with the same stored Microsoft cookies. Microsoft may answer with pages
 * that only move on after their own script ran (a reload, the form that hands the code back to the
 * school). Such a page is not a sign-in prompt: the hidden browser waits until the chain settles.
 *
 * "Bei Schulnetz neu anmelden" is shown only when signing in silently really failed: twice in a row
 * on a Microsoft page that stayed put (a password, MFA or account prompt), when there are no
 * Microsoft cookies at all, or after several answered failures over at least half an hour. Waiting
 * for the next allowed attempt (the backoff) never counts, and neither does a chain that did not
 * finish (offline, timeout): that says nothing about the sign-in and is simply tried again.
 * When the server's own sign-in also stopped on a Microsoft prompt, one such phone prompt is enough.
 */

/** How one silent sign-in attempt ended. */
enum class SilentOutcome {
    /** Landed on a signed-in Schulnetz page. */
    SIGNED_IN,

    /** Not tried: the last attempt was too recent. Never a reason to ask the user. */
    BACKOFF,

    /** No Microsoft cookies stored: nothing can sign in without the user. */
    NO_COOKIES,

    /** The redirect chain did not finish (timeout, network, blocked or cancelled load). */
    UNSETTLED,

    /** The chain settled on a Microsoft page that waits for the user (password, MFA, account picker). */
    INTERACTIVE,

    /** Schulnetz answered, but not with a signed-in page (OAuth error, login wall, no session ids). */
    FAILED,
}

/** The silent sign-in history of one connection, kept across app starts. */
data class SilentSignInState(
    val lastAttemptAt: Long = 0L,
    /** Failed attempts in a row since the last success (any kind; sets the retry gap). */
    val failures: Int = 0,
    /** Failed attempts with an answer (a Microsoft prompt or a Schulnetz page that is not signed in). */
    val answeredFailures: Int = 0,
    val firstAnsweredFailureAt: Long = 0L,
    /** Attempts in a row that settled on a Microsoft page waiting for the user. */
    val interactiveInRow: Int = 0,
)

/** Shortest gap between two silent attempts, so one refresh does not run the Microsoft chain twice. */
const val SILENT_RETRY_MIN_MS = 60_000L

/** The gap grows with each failure up to this, so a real sign-out does not load Microsoft every minute. */
const val SILENT_RETRY_MAX_MS = 30 * 60_000L

/** Answered failures before the user is asked, together with [SIGN_IN_ALERT_SPAN_MS]. */
const val SIGN_IN_ALERT_FAILURES = 3

/** The failures must span at least this long before the user is asked. */
const val SIGN_IN_ALERT_SPAN_MS = 30 * 60_000L

/** Attempts in a row on a Microsoft page that waits for the user before the user is asked. */
const val SIGN_IN_INTERACTIVE_CONFIRM = 2

/** Wait before the next silent attempt after [failures] failures in a row. */
fun silentRetryGapMs(failures: Int): Long {
    if (failures <= 0) return SILENT_RETRY_MIN_MS
    val shift = (failures - 1).coerceAtMost(5)
    return (2 * 60_000L shl shift).coerceAtMost(SILENT_RETRY_MAX_MS)
}

/** True when a silent attempt may run now. A clock that went back never blocks it. */
fun silentAttemptAllowed(state: SilentSignInState, now: Long): Boolean {
    if (state.lastAttemptAt <= 0L || now < state.lastAttemptAt) return true
    return now - state.lastAttemptAt >= silentRetryGapMs(state.failures)
}

/** The state after an attempt that ended with [outcome]. A skipped attempt ([SilentOutcome.BACKOFF]) changes nothing. */
fun afterSilentAttempt(state: SilentSignInState, outcome: SilentOutcome, now: Long): SilentSignInState = when (outcome) {
    SilentOutcome.BACKOFF -> state
    SilentOutcome.SIGNED_IN -> SilentSignInState(lastAttemptAt = now)
    // A chain that did not finish only moves the retry gap: it says nothing about the sign-in.
    SilentOutcome.UNSETTLED -> state.copy(lastAttemptAt = now, failures = state.failures + 1)
    SilentOutcome.NO_COOKIES, SilentOutcome.INTERACTIVE, SilentOutcome.FAILED -> state.copy(
        lastAttemptAt = now,
        failures = state.failures + 1,
        answeredFailures = state.answeredFailures + 1,
        firstAnsweredFailureAt = if (state.answeredFailures <= 0 || state.firstAnsweredFailureAt <= 0L) now else state.firstAnsweredFailureAt,
        interactiveInRow = if (outcome == SilentOutcome.INTERACTIVE) state.interactiveInRow + 1 else 0,
    )
}

/**
 * True when the user has to be asked to sign in again, after an attempt that ended with [outcome]
 * and left [state]. Never for a skipped attempt or a success. [serverConfirmed] (see
 * [serverConfirmsSignOut]) makes a first [SilentOutcome.INTERACTIVE] enough.
 */
fun signInAlertDue(state: SilentSignInState, outcome: SilentOutcome, now: Long, serverConfirmed: Boolean = false): Boolean = when (outcome) {
    SilentOutcome.BACKOFF, SilentOutcome.SIGNED_IN, SilentOutcome.UNSETTLED -> false
    SilentOutcome.NO_COOKIES -> true
    SilentOutcome.INTERACTIVE -> serverConfirmed || state.interactiveInRow >= SIGN_IN_INTERACTIVE_CONFIRM ||
        (state.answeredFailures >= SIGN_IN_ALERT_FAILURES && state.firstAnsweredFailureAt > 0L && now - state.firstAnsweredFailureAt >= SIGN_IN_ALERT_SPAN_MS)
    SilentOutcome.FAILED -> state.interactiveInRow >= SIGN_IN_INTERACTIVE_CONFIRM ||
        (state.answeredFailures >= SIGN_IN_ALERT_FAILURES && state.firstAnsweredFailureAt > 0L && now - state.firstAnsweredFailureAt >= SIGN_IN_ALERT_SPAN_MS)
}

/** True when the server's own sign-in ended on a Microsoft prompt (password or MFA), as the phone's did. */
fun serverConfirmsSignOut(serverNeedsReauth: Boolean, serverLastError: String): Boolean =
    serverNeedsReauth && serverLastError in setOf("microsoft", "password")

/** Shortest gap between two cookie hand-overs to the server after the phone signed in again. */
const val RELINK_MIN_GAP_MS = 2 * 60_000L

/** While the server's own sign-in stays broken, the phone hands over its cookies at most this often. */
const val RELINK_SERVER_SIGNED_OUT_GAP_MS = 30 * 60_000L

/**
 * True when the phone should hand its current Microsoft cookies to the server (the same PUT /link the
 * visible sign-in sends): only after the phone's own read worked, and either the phone just signed in
 * again ([freshSignIn]) or the server reports that its own sign-in ended ([serverNeedsReauth]).
 */
fun serverRelinkDue(ownReadOk: Boolean, freshSignIn: Boolean, serverNeedsReauth: Boolean, lastRelinkAt: Long, now: Long): Boolean {
    if (!ownReadOk || (!freshSignIn && !serverNeedsReauth)) return false
    if (lastRelinkAt <= 0L || now < lastRelinkAt) return true
    val since = now - lastRelinkAt
    return if (freshSignIn) since >= RELINK_MIN_GAP_MS else since >= RELINK_SERVER_SIGNED_OUT_GAP_MS
}

/**
 * True when the phone should send a sign-in again that the server has not confirmed: the first retry after the usual
 * gap, then every 30 minutes, so retries never use up the server's hourly link limit. [tries] counts the PUT /link
 * sent since that sign-in.
 */
fun pendingRelinkDue(tries: Int, lastRelinkAt: Long, now: Long): Boolean =
    serverRelinkDue(ownReadOk = true, freshSignIn = tries <= 1, serverNeedsReauth = true, lastRelinkAt = lastRelinkAt, now = now)

/** How long the hidden browser waits on a Microsoft page before it reads it: its script may still move on. */
const val MICROSOFT_SETTLE_MS = 6_000L

/** Time budget of a load that may run the Microsoft chain (the start page or the school landing). */
const val SIGN_IN_LOAD_BUDGET_S = 45L

/** Pause after a page finished loading before the hidden browser reads it. */
fun capturePauseMs(finishedUrl: String, timetable: Boolean): Long {
    val host = runCatching { URI(finishedUrl).host }.getOrNull()?.lowercase().orEmpty()
    return when {
        isMicrosoftLoginHost(host) -> MICROSOFT_SETTLE_MS
        timetable -> 1_600L
        else -> 350L
    }
}

/** True for a load that can run the Microsoft chain: Schulnetz's start page or the bare school landing. */
fun mayRunSignIn(url: String): Boolean {
    val parsed = runCatching { URI(url) }.getOrNull() ?: return false
    val path = (parsed.rawPath ?: "").trimEnd('/').lowercase()
    val query = parsed.rawQuery.orEmpty().lowercase()
    if (path.endsWith("/aksa") || path.isEmpty()) return true
    return path.endsWith("/index.php") && Regex("""(?:^|&)pageid=1(?:&|$)""").containsMatchIn(query)
}

private val HANDBACK_FORM = Regex("""(?is)<form\b[^>]*\baction\s*=\s*["']?(https://[^"'\s>]+)""")

/**
 * True for a Microsoft page that moves on by itself: the form that hands the sign-in back to the
 * school (form_post, "Working..."). Its script submits it; the hidden browser keeps waiting.
 */
fun microsoftPageContinues(url: String, html: String, extraHosts: Set<String> = emptySet()): Boolean {
    val host = runCatching { URI(url).host }.getOrNull()?.lowercase().orEmpty()
    fun identity(value: String) = isMicrosoftLoginHost(value) || extraHosts.any { value == it || value.endsWith(".$it") }
    if (!identity(host)) return false
    val lower = html.lowercase()
    if (Regex("""name\s*=\s*["']?hiddenform""").containsMatchIn(lower)) return true
    val carriesCode = Regex("""name\s*=\s*["']?(code|id_token)["'\s>]""").containsMatchIn(lower)
    if (carriesCode) {
        val target = HANDBACK_FORM.find(html)?.groupValues?.get(1)
        val targetHost = target?.let { runCatching { URI(it).host }.getOrNull()?.lowercase() }.orEmpty()
        if (targetHost.isNotEmpty() && !identity(targetHost)) return true
    }
    return Regex("""<title>\s*working\.\.\.\s*</title>""").containsMatchIn(lower)
}

/**
 * A load that ended without a page (timeout, cancelled, blocked navigation, network error) says
 * nothing about the sign-in: it is a failed load, never a sign-in prompt, even when the chain was on a
 * Microsoft host at that moment.
 */
fun unloadedPage(body: String, error: String?): Boolean = body.isBlank() && !error.isNullOrBlank()
