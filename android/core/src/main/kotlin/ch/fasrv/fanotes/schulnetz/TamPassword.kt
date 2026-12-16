package ch.fasrv.fanotes.schulnetz

import org.jsoup.Jsoup
import java.net.URI

/*
 * Signing in to TAM again with the password the user chose to save on the phone (owner's OK of 2026-12-16).
 * The password stays sealed on the phone; it is only typed into the school's own login form, in the hidden
 * browser, exactly like the user does. It is never logged and never sent anywhere else.
 */

/** How a password sign-in to TAM ended. */
enum class TamPasswordOutcome {
    /** A signed-in school page. */
    SIGNED_IN,

    /** No answer (timeout, network, a cancelled load): the password may or may not have been checked. */
    UNSETTLED,

    /** The plain login form again: TAM refused the user name or password. The saved password is dropped. */
    REJECTED,

    /** TAM wants the person (a captcha, an SMS code or a new password). */
    INTERACTIVE,

    /** Any other page. */
    FAILED,
}

const val TAM_USER_MAX = 256
const val TAM_PASSWORD_MAX = 1024

/**
 * Sends the password form at most this many times in a row without a clear answer; then the user is asked,
 * so a password that might be wrong is not tried again and again (TAM may lock the account).
 */
const val TAM_PASSWORD_UNCLEAR_MAX = 2

/** A user name and password worth keeping: both there, not absurdly long, no control characters in the name. */
fun tamCredentialUsable(user: String, password: String): Boolean =
    user.isNotBlank() && password.isNotEmpty() &&
        user.length <= TAM_USER_MAX && password.length <= TAM_PASSWORD_MAX &&
        user.none { it.isISOControl() }

/**
 * The school's own password form on a page that is not signed in: a POST form on https [TAM_HOST] under the
 * school's path of [root], with a visible `loginuser` field and a `loginpassword` password field.
 */
fun tamPasswordForm(html: String, root: String): Boolean {
    if (html.isBlank() || tamHasIdentity(html)) return false
    val slug = tamSlug(root).ifBlank { return false }
    // Relative actions resolve against the school page the form is on; an empty one posts to that page.
    val doc = Jsoup.parse(html, root)
    return doc.select("form").any { form ->
        val user = form.selectFirst("input[name=loginuser]")
        val password = form.selectFirst("input[name=loginpassword]")
        val action = runCatching { URI(if (form.attr("action").isBlank()) root else form.absUrl("action")) }.getOrNull()
        user != null && !user.attr("type").equals("hidden", ignoreCase = true) &&
            password != null && password.attr("type").equals("password", ignoreCase = true) &&
            form.attr("method").equals("post", ignoreCase = true) &&
            action != null && action.scheme.equals("https", ignoreCase = true) && action.host.equals(TAM_HOST, ignoreCase = true) &&
            action.path.orEmpty().trimStart('/').substringBefore('/') == slug
    }
}

/** TAM asks for the person: a captcha, an SMS code or a new password. */
fun tamNeedsPerson(html: String): Boolean =
    TAM_PERSON_MARKERS.any { html.contains(it, ignoreCase = true) }

private val TAM_PERSON_MARKERS = listOf("id=\"captcha", "id='captcha", "lo-sms-dialog", "lo-set-pw")

/** The page the hidden browser ended on after it sent the password form. */
fun tamPasswordOutcome(url: String, html: String, root: String, error: String?): TamPasswordOutcome = when {
    unloadedPage(html, error) || html.isBlank() -> TamPasswordOutcome.UNSETTLED
    tamSignedIn(url, html, root) -> TamPasswordOutcome.SIGNED_IN
    tamNeedsPerson(html) -> TamPasswordOutcome.INTERACTIVE
    tamLoginPage(html) -> TamPasswordOutcome.REJECTED
    else -> TamPasswordOutcome.FAILED
}

/**
 * Whether the hidden browser may send the saved password now: only with a saved password, and not after
 * [TAM_PASSWORD_UNCLEAR_MAX] tries in a row that got no clear answer.
 */
fun tamPasswordAttemptAllowed(saved: Boolean, unclearInRow: Int): Boolean = saved && unclearInRow < TAM_PASSWORD_UNCLEAR_MAX
