package ch.fasrv.fanotes.companion

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the hidden browser may navigate to: Schulnetz connections are unchanged, a TAM connection gets its own pages and stored hosts. */
class TamBrowserGuardTest {
    private val tamPage = "https://intranet.tam.ch/bmz/"

    @Test fun aSchulnetzBrowserNeverOpensTheIntranetOrAStoredHost() {
        assertFalse(SchulnetzBrowser.navigationAllowed(tamPage))
        assertFalse(SchulnetzBrowser.navigationAllowed("https://idp.example.ch/login", false, setOf("idp.example.ch")))
        assertTrue(SchulnetzBrowser.navigationAllowed("https://login.microsoftonline.com/common/oauth2"))
        assertTrue(SchulnetzBrowser.navigationAllowed("https://www.schulnetz-ag.ch/aksa/index.php?pageid=1"))
    }

    @Test fun aTamBrowserOpensTheIntranetOverHttpsWithoutActions() {
        assertTrue(SchulnetzBrowser.navigationAllowed(tamPage, true))
        assertTrue(SchulnetzBrowser.navigationAllowed("https://intranet.tam.ch/auth/oidc?school=bmz", true))
        assertTrue(SchulnetzBrowser.navigationAllowed("https://login.microsoftonline.com/common/oauth2", true))
        assertFalse(SchulnetzBrowser.navigationAllowed("http://intranet.tam.ch/bmz/", true))
        assertFalse(SchulnetzBrowser.navigationAllowed("https://intranet.tam.ch/bmz/logout", true))
        assertFalse(SchulnetzBrowser.navigationAllowed("https://intranet.tam.ch/bmz/enrollment/index/enroll/enrollment/3", true))
    }

    @Test fun onlyTheStoredIdentityHostsOfThatBrowserAreAdded() {
        val hosts = setOf("idp.example.ch")
        assertTrue(SchulnetzBrowser.navigationAllowed("https://idp.example.ch/login", true, hosts))
        assertTrue(SchulnetzBrowser.navigationAllowed("https://sso.idp.example.ch/login", true, hosts))
        assertFalse(SchulnetzBrowser.navigationAllowed("https://other.example.ch/login", true, hosts))
        assertFalse(SchulnetzBrowser.navigationAllowed("http://idp.example.ch/login", true, hosts))
        assertFalse(SchulnetzBrowser.navigationAllowed("https://idp.example.ch/login", true))
    }
}
