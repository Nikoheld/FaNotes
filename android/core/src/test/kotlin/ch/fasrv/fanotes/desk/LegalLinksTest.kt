package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals

class LegalLinksTest {
    @Test
    fun theInAppLegalLinksPointAtTheSitePagesGooglePlayChecks() {
        assertEquals("https://fanotes.fasrv.ch/privacy", LEGAL_PRIVACY_URL)
        assertEquals("https://fanotes.fasrv.ch/delete-account", LEGAL_DELETE_ACCOUNT_URL)
    }
}
