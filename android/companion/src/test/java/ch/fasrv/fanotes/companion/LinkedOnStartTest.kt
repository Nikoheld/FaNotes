package ch.fasrv.fanotes.companion

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LinkedOnStartTest {
    @Test fun aConfirmedSchulnetzLinkStaysConnectedAfterARestart() {
        // Before: link.linked started false and only a successful status call set it, so a skipped or failed
        // call left "Nicht verbunden" on screen until the user opened the school session.
        assertTrue(linkedOnStart(current = false, tamSignedIn = false, serverConfirmed = true))
    }

    @Test fun aTamSignInCountsAsConnected() {
        assertTrue(linkedOnStart(current = false, tamSignedIn = true, serverConfirmed = false))
    }

    @Test fun neverLinkedStaysNotConnected() {
        assertFalse(linkedOnStart(current = false, tamSignedIn = false, serverConfirmed = false))
    }

    @Test fun aKnownLinkIsKept() {
        assertTrue(linkedOnStart(current = true, tamSignedIn = false, serverConfirmed = false))
    }
}
