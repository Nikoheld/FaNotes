package ch.fasrv.fanotes.schulnetz

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The saved-password sign-in to TAM: which form it fills, how it reads the answer, when it stops. Synthetic pages only. */
class TamPasswordTest {
    private fun fixture(name: String): String =
        requireNotNull(javaClass.classLoader.getResource("tam/$name")) { name }.readText()

    private val root = "https://intranet.tam.ch/tbz"

    private fun loginPage(action: String = "/tbz", method: String = "post", userType: String = "text", passwordType: String = "password", extra: String = "") = """
        <!DOCTYPE html><html><body>
        <form name="login-form" class="login-form showForm" action="$action" method="$method">
        <input type="hidden" name="hash" value="0123456789abcdef"/>
        <input type="hidden" name="loginschool" value="tbz"/>
        <input type="$userType" id="loginuser" name="loginuser"/>
        <input type="$passwordType" id="loginpassword" name="loginpassword"/>
        <button type="submit">Login</button>
        </form>$extra</body></html>
    """.trimIndent()

    @Test fun theSchoolsOwnPasswordFormIsRecognised() {
        assertTrue(tamPasswordForm(loginPage(), root))
        assertTrue(tamPasswordForm(loginPage(action = "https://intranet.tam.ch/tbz"), root))
        assertTrue(tamPasswordForm(fixture("login-oidc.html"), root))
        // An empty action posts to the page itself.
        assertTrue(tamPasswordForm(loginPage(action = ""), root))
    }

    @Test fun anyOtherFormIsNotFilled() {
        assertFalse(tamPasswordForm(loginPage(action = "/bmz"), root), "another school")
        assertFalse(tamPasswordForm(loginPage(action = "https://evil.example.ch/tbz"), root), "another host")
        assertFalse(tamPasswordForm(loginPage(action = "http://intranet.tam.ch/tbz"), root), "plain http")
        assertFalse(tamPasswordForm(loginPage(method = "get"), root), "a GET form would put the password in the address")
        assertFalse(tamPasswordForm(loginPage(userType = "hidden"), root), "the session-timeout form of a signed-in page")
        assertFalse(tamPasswordForm(loginPage(passwordType = "text"), root))
        assertFalse(tamPasswordForm(fixture("signed-in.html"), "https://intranet.tam.ch/bmz"), "a signed-in page")
        assertFalse(tamPasswordForm("", root))
        assertFalse(tamPasswordForm(loginPage(), "https://intranet.tam.ch/"), "no school path")
    }

    @Test fun theAnswerToTheFormIsRead() {
        assertEquals(TamPasswordOutcome.SIGNED_IN, tamPasswordOutcome("https://intranet.tam.ch/bmz/", fixture("signed-in.html"), "https://intranet.tam.ch/bmz", null))
        assertEquals(TamPasswordOutcome.REJECTED, tamPasswordOutcome("https://intranet.tam.ch/tbz", loginPage(), root, null))
        assertEquals(TamPasswordOutcome.INTERACTIVE, tamPasswordOutcome("https://intranet.tam.ch/tbz", loginPage(extra = "<div id=\"captcha-element\"><input id=\"captcha\" type=\"text\"></div>"), root, null))
        assertEquals(TamPasswordOutcome.INTERACTIVE, tamPasswordOutcome("https://intranet.tam.ch/tbz", loginPage(extra = "<div id=\"lo-sms-dialog\" title=\"SMS\"></div>"), root, null))
        assertEquals(TamPasswordOutcome.INTERACTIVE, tamPasswordOutcome("https://intranet.tam.ch/tbz", "<div class=\"lo-set-pw\"></div>", root, null))
        assertEquals(TamPasswordOutcome.UNSETTLED, tamPasswordOutcome("https://intranet.tam.ch/tbz", "", root, "timeout"))
        assertEquals(TamPasswordOutcome.UNSETTLED, tamPasswordOutcome("https://intranet.tam.ch/tbz", "", root, null))
        assertEquals(TamPasswordOutcome.FAILED, tamPasswordOutcome("https://intranet.tam.ch/tbz/error", "<html><body>Fehler</body></html>", root, null))
    }

    @Test fun theLoginPageItselfIsNotAnAskForThePerson() {
        // The real login page carries a hidden SMS setting; only the dialog means a code is asked for.
        assertFalse(tamNeedsPerson(loginPage(extra = "<input type=\"hidden\" id=\"lo-sms-env\" value=\"x\"/>")))
    }

    @Test fun onlyUsableCredentialsAreKept() {
        assertTrue(tamCredentialUsable("demo.student", "p\"a'ss\\w</script>ord ü"))
        assertFalse(tamCredentialUsable(" ", "x"))
        assertFalse(tamCredentialUsable("demo", ""))
        assertFalse(tamCredentialUsable("de\nmo", "x"))
        assertFalse(tamCredentialUsable("d".repeat(TAM_USER_MAX + 1), "x"))
        assertFalse(tamCredentialUsable("demo", "x".repeat(TAM_PASSWORD_MAX + 1)))
    }

    @Test fun unclearAnswersStopTheTriesBeforeTamCouldLockTheAccount() {
        assertTrue(tamPasswordAttemptAllowed(saved = true, unclearInRow = 0))
        assertTrue(tamPasswordAttemptAllowed(saved = true, unclearInRow = TAM_PASSWORD_UNCLEAR_MAX - 1))
        assertFalse(tamPasswordAttemptAllowed(saved = true, unclearInRow = TAM_PASSWORD_UNCLEAR_MAX))
        assertFalse(tamPasswordAttemptAllowed(saved = false, unclearInRow = 0))
    }
}
