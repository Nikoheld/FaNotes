package ch.fasrv.fanotes.schulnetz

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SilentSignInTest {
    private val now = 1_800_000_000_000L
    private val minute = 60_000L

    @Test
    fun theBackoffNeverAsksTheUserToSignIn() {
        val failed = afterSilentAttempt(SilentSignInState(), SilentOutcome.UNSETTLED, now)
        assertFalse(silentAttemptAllowed(failed, now + 30_000))
        // A skipped attempt changes nothing and is never a reason for the alert.
        assertEquals(failed, afterSilentAttempt(failed, SilentOutcome.BACKOFF, now + 30_000))
        assertFalse(signInAlertDue(failed, SilentOutcome.BACKOFF, now + 30_000))
        // Not even after many skipped attempts long after the first failure.
        var state = failed
        repeat(50) { state = afterSilentAttempt(state, SilentOutcome.BACKOFF, now + it * minute) }
        assertEquals(failed, state)
        assertFalse(signInAlertDue(state, SilentOutcome.BACKOFF, now + 50 * minute))
    }

    @Test
    fun oneInteractivePageIsNotEnoughTwoInARowAre() {
        val once = afterSilentAttempt(SilentSignInState(), SilentOutcome.INTERACTIVE, now)
        assertFalse(signInAlertDue(once, SilentOutcome.INTERACTIVE, now))
        assertTrue(silentAttemptAllowed(once, now + silentRetryGapMs(1)))
        val twice = afterSilentAttempt(once, SilentOutcome.INTERACTIVE, now + 2 * minute)
        assertTrue(signInAlertDue(twice, SilentOutcome.INTERACTIVE, now + 2 * minute))
        // A Schulnetz answer in between breaks the row; a chain that did not finish does not.
        val broken = afterSilentAttempt(afterSilentAttempt(once, SilentOutcome.FAILED, now + 2 * minute), SilentOutcome.INTERACTIVE, now + 6 * minute)
        assertEquals(1, broken.interactiveInRow)
        assertFalse(signInAlertDue(broken, SilentOutcome.INTERACTIVE, now + 6 * minute))
        val offline = afterSilentAttempt(afterSilentAttempt(once, SilentOutcome.UNSETTLED, now + 2 * minute), SilentOutcome.INTERACTIVE, now + 6 * minute)
        assertEquals(2, offline.interactiveInRow)
    }

    @Test
    fun repeatedFailuresAskOnlyAfterHalfAnHour() {
        var state = SilentSignInState()
        state = afterSilentAttempt(state, SilentOutcome.FAILED, now)
        state = afterSilentAttempt(state, SilentOutcome.FAILED, now + 2 * minute)
        state = afterSilentAttempt(state, SilentOutcome.FAILED, now + 6 * minute)
        assertEquals(3, state.answeredFailures)
        assertFalse(signInAlertDue(state, SilentOutcome.FAILED, now + 6 * minute), "three failures within minutes are not enough")
        state = afterSilentAttempt(state, SilentOutcome.FAILED, now + 31 * minute)
        assertTrue(signInAlertDue(state, SilentOutcome.FAILED, now + 31 * minute))
    }

    @Test
    fun aChainThatNeverFinishesIsRetriedButNeverAsksTheUser() {
        var state = SilentSignInState()
        var at = now
        repeat(20) {
            state = afterSilentAttempt(state, SilentOutcome.UNSETTLED, at)
            assertFalse(signInAlertDue(state, SilentOutcome.UNSETTLED, at))
            at += silentRetryGapMs(state.failures)
        }
        assertEquals(20, state.failures)
        assertEquals(0, state.answeredFailures)
    }

    @Test
    fun noMicrosoftCookiesAsksAtOnce() {
        val state = afterSilentAttempt(SilentSignInState(), SilentOutcome.NO_COOKIES, now)
        assertTrue(signInAlertDue(state, SilentOutcome.NO_COOKIES, now))
    }

    @Test
    fun aSuccessStartsOverAndRetriesKeepComing() {
        var state = SilentSignInState()
        var at = now
        // Retries continue with a growing gap, never stopping.
        repeat(10) {
            assertTrue(silentAttemptAllowed(state, at))
            state = afterSilentAttempt(state, SilentOutcome.UNSETTLED, at)
            at += silentRetryGapMs(state.failures)
        }
        assertEquals(SILENT_RETRY_MAX_MS, silentRetryGapMs(state.failures))
        val ok = afterSilentAttempt(state, SilentOutcome.SIGNED_IN, at)
        assertEquals(SilentSignInState(lastAttemptAt = at), ok)
        assertFalse(signInAlertDue(ok, SilentOutcome.SIGNED_IN, at))
        // Right after a success the next attempt waits the shortest gap only.
        assertFalse(silentAttemptAllowed(ok, at + 30_000))
        assertTrue(silentAttemptAllowed(ok, at + SILENT_RETRY_MIN_MS))
        // A clock that went back never blocks an attempt.
        assertTrue(silentAttemptAllowed(ok, at - minute))
    }

    @Test
    fun thePhoneHandsItsCookiesToTheServerAfterSigningInAgainOrWhenTheServerIsSignedOut() {
        // After a silent sign-in: at once, then not twice within two minutes.
        assertTrue(serverRelinkDue(ownReadOk = true, freshSignIn = true, serverNeedsReauth = false, lastRelinkAt = 0L, now = now))
        assertFalse(serverRelinkDue(true, true, false, now - minute, now))
        assertTrue(serverRelinkDue(true, true, false, now - RELINK_MIN_GAP_MS, now))
        // The server lost its sign-in while the phone reads fine: hand over, at most every half hour.
        assertTrue(serverRelinkDue(true, false, true, 0L, now))
        assertFalse(serverRelinkDue(true, false, true, now - 10 * minute, now))
        assertTrue(serverRelinkDue(true, false, true, now - RELINK_SERVER_SIGNED_OUT_GAP_MS, now))
        // Never when the phone's own read failed, and not when nothing is wrong.
        assertFalse(serverRelinkDue(false, true, true, 0L, now))
        assertFalse(serverRelinkDue(true, false, false, 0L, now))
    }

    @Test fun anUnconfirmedSignInIsSentAgainSoonOnceAndThenRarely() {
        val now = 10_000_000_000L
        val minute = 60_000L
        assertTrue(pendingRelinkDue(1, now - RELINK_MIN_GAP_MS, now))
        assertFalse(pendingRelinkDue(1, now - minute, now))
        assertFalse(pendingRelinkDue(2, now - 29 * minute, now))
        assertTrue(pendingRelinkDue(2, now - 30 * minute, now))
    }

    @Test
    fun microsoftPagesGetTimeToMoveOn() {
        assertEquals(MICROSOFT_SETTLE_MS, capturePauseMs("https://login.microsoftonline.com/common/oauth2/authorize?client_id=x", false))
        assertEquals(350L, capturePauseMs("https://www.schulnetz-ag.ch/aksa/index.php?pageid=1&id=abcd&transid=ef01", false))
        assertEquals(1_600L, capturePauseMs("https://www.schulnetz-ag.ch/aksa/index.php?pageid=22202&id=abcd&transid=ef01", true))
        assertTrue(mayRunSignIn("https://www.schulnetz-ag.ch/aksa/index.php?pageid=1"))
        assertTrue(mayRunSignIn("https://www.schulnetz-ag.ch/aksa/"))
        assertFalse(mayRunSignIn("https://www.schulnetz-ag.ch/aksa/index.php?pageid=21311&id=abcd&transid=ef01"))
        assertFalse(mayRunSignIn("https://www.schulnetz-ag.ch/aksa/index.php?pageid=12&id=abcd&transid=ef01"))
    }

    @Test
    fun theFormThatHandsTheSignInBackIsNotAPrompt() {
        val ms = "https://login.microsoftonline.com/common/oauth2/authorize"
        val handBack = """<html><head><title>Working...</title></head><body><form method="POST" name="hiddenform" action="https://www.schulnetz-ag.ch/aksa/index.php"><input type="hidden" name="code" value="synthetic-code"/><input type="hidden" name="state" value="synthetic-state"/><noscript><p>Script is disabled. Click Submit to continue.</p><input type="submit" value="Submit"/></noscript></form><script>document.forms[0].submit();</script></body></html>"""
        assertTrue(microsoftPageContinues(ms, handBack))
        val unnamed = """<html><body><form method="post" action="https://www.schulnetz-ag.ch/aksa/"><input type="hidden" name="id_token" value="synthetic"></form></body></html>"""
        assertTrue(microsoftPageContinues(ms, unnamed))
        val prompt = """<html><head><title>Sign in to your account</title></head><body><script>${'$'}Config={"pgid":"ConvergedSignIn"};</script><form method="post" action="https://login.microsoftonline.com/common/login"><input type="email" name="loginfmt"><input type="password" name="passwd"></form></body></html>"""
        assertFalse(microsoftPageContinues(ms, prompt))
        assertEquals(SessionProblem.INTERACTIVE, classifySchulnetzPage(ms, prompt).problem)
        // Only on a Microsoft host: a school page is never "continuing".
        assertFalse(microsoftPageContinues("https://www.schulnetz-ag.ch/aksa/index.php?pageid=1", handBack))
    }

    @Test
    fun aLoadThatEndedWithoutAPageIsNotASignInPrompt() {
        assertTrue(unloadedPage("", "timeout"))
        assertTrue(unloadedPage("  ", "navigation-blocked"))
        assertFalse(unloadedPage("", null))
        assertFalse(unloadedPage("<html></html>", "timeout"))
    }

    @Test
    fun aServerThatAlsoStoppedOnMicrosoftMakesOnePromptEnough() {
        val once = afterSilentAttempt(SilentSignInState(), SilentOutcome.INTERACTIVE, now)
        assertFalse(signInAlertDue(once, SilentOutcome.INTERACTIVE, now))
        assertTrue(signInAlertDue(once, SilentOutcome.INTERACTIVE, now, serverConfirmed = true))
        val failed = afterSilentAttempt(SilentSignInState(), SilentOutcome.FAILED, now)
        assertFalse(signInAlertDue(failed, SilentOutcome.FAILED, now, serverConfirmed = true))
        assertFalse(signInAlertDue(once, SilentOutcome.UNSETTLED, now, serverConfirmed = true))
        assertFalse(signInAlertDue(once, SilentOutcome.BACKOFF, now, serverConfirmed = true))
        assertFalse(signInAlertDue(once, SilentOutcome.SIGNED_IN, now, serverConfirmed = true))
    }

    @Test
    fun theServerConfirmsOnlyAMicrosoftOrPasswordStop() {
        assertTrue(serverConfirmsSignOut(true, "microsoft"))
        assertTrue(serverConfirmsSignOut(true, "password"))
        assertFalse(serverConfirmsSignOut(true, "network"))
        assertFalse(serverConfirmsSignOut(false, "microsoft"))
        assertFalse(serverConfirmsSignOut(true, ""))
    }
}
