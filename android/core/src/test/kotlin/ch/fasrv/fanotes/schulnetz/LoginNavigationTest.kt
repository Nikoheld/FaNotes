package ch.fasrv.fanotes.schulnetz

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class LoginNavigationTest {
    private val base = AKSA_SCHULNETZ_BASE
    private val msPage = "https://login.microsoftonline.com/0b1c2d3e-0000-4000-8000-123456789abc/oauth2/v2.0/authorize?client_id=x&state=y"
    private val schoolPage = "$base/index.php?pageid=1"

    private fun decide(url: String, source: String? = msPage, federated: Set<String> = emptySet(), main: Boolean = true) =
        loginNavigationDecision(url, base, source, federated, main)

    @Test
    fun microsoftSignInMfaProofUpSsoAndResetPagesOpenInTheVisibleSignIn() {
        listOf(
            "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1",
            "https://login.microsoftonline.com/common/login",
            "https://login.microsoftonline.com/kmsi",
            "https://login.live.com/oauth20_authorize.srf",
            "https://mysignins.microsoft.com/register?csrf=1",
            "https://mysecurityinfo.microsoft.com/",
            "https://account.activedirectory.windowsazure.com/proofup.aspx?proofup=1",
            "https://aka.ms/mfasetup",
            "https://go.microsoft.com/fwlink/?linkid=1",
            "https://autologon.microsoftazuread-sso.com/tenant.example/winauth/sso",
            "https://passwordreset.microsoftonline.com/?ru=x",
            "https://account.live.com/proofs/Add",
            "https://device.login.microsoftonline.com/",
            "https://aadcdn.msftauth.net/shared/1.0/content/js/x.js",
            "https://enterpriseregistration.windows.net/x",
        ).forEach { url ->
            val decision = decide(url, source = schoolPage)
            assertTrue(decision.allowed, url)
            assertEquals(LoginNavKind.IDENTITY, decision.kind, url)
        }
    }

    @Test
    fun aFederatedIdentityProviderOpensWhenAMicrosoftPageLeadsThereAndStaysAdmitted() {
        val first = decide("https://sts.school-idp.example/adfs/ls/?SAMLRequest=abc", source = msPage)
        assertTrue(first.allowed)
        assertEquals(LoginNavKind.FEDERATED, first.kind)
        assertEquals("sts.school-idp.example", first.admitsHost)
        val admitted = setOf("sts.school-idp.example")
        // Its own next steps (from the IdP page itself) and the way back to Microsoft.
        val next = decide("https://sts.school-idp.example/adfs/ls/mfa", source = "https://sts.school-idp.example/adfs/ls/", federated = admitted)
        assertTrue(next.allowed)
        assertNull(next.admitsHost)
        assertTrue(decide("https://login.microsoftonline.com/login.srf", source = "https://sts.school-idp.example/adfs/ls/", federated = admitted).allowed)
        // A second factor of the IdP (another host) is reached from the admitted IdP page.
        assertTrue(decide("https://api-1.mfa-vendor.example/frame", source = "https://sts.school-idp.example/adfs/ls/", federated = admitted).allowed)
    }

    @Test
    fun otherHostsStayBlockedUnlessAnIdentityPageLeadsThere() {
        // From a Schulnetz page, an outside host is not an identity step.
        val fromSchool = decide("https://tracker.example/x", source = schoolPage)
        assertFalse(fromSchool.allowed)
        assertEquals("not-identity", fromSchool.reason)
        assertFalse(decide("https://tracker.example/x", source = null).allowed)
        // Sub-frames never admit a new host.
        assertFalse(decide("https://idp.example/x", main = false).allowed)
        // Plain http, IP literals and look-alike Schulnetz hosts never open.
        assertFalse(decide("http://login.microsoftonline.com/common/login").allowed)
        assertFalse(decide("https://203.0.113.5/adfs").allowed)
        assertFalse(decide("https://schulnetz-ag.ch.evil.example/aksa").allowed)
        assertFalse(decide("https://evilschulnetz-ag.ch/aksa").allowed)
        assertFalse(decide("https://login.microsoftonline.com.evil.example/").allowed)
        // An http source page does not count as an identity page.
        assertFalse(decide("https://idp.example/x", source = "http://login.microsoftonline.com/").allowed)
    }

    @Test
    fun schulnetzPagesKeepEveryReadOnlyBlockInTheVisibleSignIn() {
        listOf(
            "$base/index.php?pageid=9999",
            "$base/index.php?pageid=1&action=global_logout",
            "$base/index.php?pageid=23118",
            "$base/index.php?pageid=23100&id=a1&transid=b2",
            "$base/index.php?pageid=21311&action=confirm",
            "$base/authorize.php?client_id=x",
            "$base/xajax_js/xajax_core.js?action=save",
            "$base/index.php?pageid=21311&eschool=1",
            "$base/rest/v1/me/notifications/token",
        ).forEach { url ->
            // Even when a Microsoft or federated page leads there.
            val decision = decide(url, source = msPage, federated = setOf("www.schulnetz-ag.ch"))
            assertFalse(decision.allowed, url)
            assertEquals("schulnetz-read-only", decision.reason, url)
            assertNull(decision.admitsHost, url)
        }
        assertTrue(decide("$base/index.php?pageid=1").allowed)
        assertTrue(decide("$base/").allowed)
        assertTrue(decide("$base/loginto.php?mode=0").allowed)
        assertTrue(decide("$base/index.php?pageid=21311&id=abc&transid=def").allowed)
    }

    @Test
    fun theServerAndPollerRulesAreUnchanged() {
        // The headless reader, the bridge and schulnetzCallAllowed still only know the classic login hosts.
        assertFalse(isMicrosoftLoginHost("mysignins.microsoft.com"))
        assertFalse(isMicrosoftLoginHost("account.activedirectory.windowsazure.com"))
        assertFalse(isMicrosoftLoginHost("autologon.microsoftazuread-sso.com"))
        assertFalse(isMicrosoftLoginHost("passwordreset.microsoftonline.com"))
        assertFalse(isMicrosoftLoginHost("sts.school-idp.example"))
        assertTrue(isMicrosoftLoginHost("login.microsoftonline.com"))
        assertFalse(schulnetzCallAllowed("GET", "https://mysignins.microsoft.com/register"))
        assertFalse(schulnetzCallAllowed("GET", "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"))
        assertFalse(schulnetzCallAllowed("POST", "https://sts.school-idp.example/adfs/ls/", "code=x"))
        assertFalse(webReadAllowed("https://mysignins.microsoft.com/"))
        assertFalse(bridgeCallAllowed("n", "n", "https://mysignins.microsoft.com/"))
        assertFalse(bridgeCallAllowed("n", "n", "https://sts.school-idp.example/"))
        // The old visible rule, which other callers use, is unchanged too.
        assertFalse(loginWebViewAllowed("https://mysignins.microsoft.com/register", base))
        assertTrue(loginWebViewAllowed("https://login.microsoftonline.com/common/login", base))
        assertFalse(loginWebViewAllowed("$base/index.php?pageid=9999", base))
        // And the request filter keeps blocking Schulnetz actions.
        assertTrue(schulnetzActionBlocked("$base/index.php?pageid=9999"))
        assertTrue(schulnetzActionBlocked("$base/index.php?pageid=23118"))
    }

    @Test
    fun authenticatorLinksAreHandedToAnAppOnlyFromAnIdentityPage() {
        val intent = "intent://auth#Intent;scheme=msauth;package=com.azure.authenticator;end"
        val app = decide(intent)
        assertTrue(app.allowed)
        assertEquals(LoginNavKind.APP_LINK, app.kind)
        assertTrue(decide("msauth://com.example/redirect").allowed)
        assertFalse(decide(intent, source = schoolPage).allowed)
        assertFalse(decide(intent, main = false).allowed)
        listOf("javascript:alert(1)", "file:///sdcard/x", "content://x/y", "data:text/html,x", "about:blank").forEach { url ->
            assertFalse(decide(url).allowed, url)
        }
    }

    @Test
    fun logPathsCarryNoQueryTenantTokenOrName() {
        assertEquals("/<tenant>/oauth2/v2.0/authorize", loginLogPath(msPage))
        assertEquals("/aksa/index.php", loginLogPath("$base/index.php?pageid=1&id=abcdef12&transid=1234abcd"))
        assertEquals("/aksa/<name>/index.php", loginLogPath("https://www.schulnetz-ag.ch/aksa/first.last/index.php"))
        assertEquals("/users/<user>/x", loginLogPath("https://idp.example/users/first.last@school.example/x"))
        assertEquals("/s/<id>", loginLogPath("https://idp.example/s/AbC123dEf456GhI789jKl012"))
        assertEquals("/proofup.aspx", loginLogPath("https://account.activedirectory.windowsazure.com/proofup.aspx?proofup=1#frag"))
        val decision = decide("https://login.microsoftonline.com/common/login?username=first.last%40school.example&code=secret")
        assertFalse(decision.path.contains("first"))
        assertFalse(decision.path.contains("secret"))
        assertFalse(decision.path.contains("?"))
    }

    @Test
    fun consoleMessagesLoseUrlsNamesAndStrings() {
        val clean = sanitizeConsoleMessage("Uncaught TypeError: Cannot read 'first.last@school.example' at https://login.microsoftonline.com/common/login?code=secret 123456789")
        assertFalse(clean.contains("first.last"))
        assertFalse(clean.contains("secret"))
        assertFalse(clean.contains("123456789"))
        assertTrue(clean.startsWith("Uncaught TypeError: Cannot read <s>"))
        assertTrue(clean.contains("<url:login.microsoftonline.com/common/login>"))
        assertEquals("login.microsoftonline.com/common/login", consoleSourceForLog("https://login.microsoftonline.com/common/login?x=1"))
        assertTrue(sanitizeConsoleMessage("x".repeat(500)).length <= 140)
    }

    @Test
    fun theContentProbeSpotsABlankPage() {
        val blank = parseLoginContentProbe("\"complete,0,1,37,412,800\"")
        assertNotNull(blank)
        assertTrue(blank.blank)
        val shown = parseLoginContentProbe("complete,214,58,310,412,800")!!
        assertFalse(shown.blank)
        assertTrue(parseLoginContentProbe("complete,120,5,9,0,0")!!.blank)
        assertNull(parseLoginContentProbe("error"))
        assertNull(parseLoginContentProbe("null"))
        assertNull(parseLoginContentProbe("<b>,1,2,3,4,5"))
        assertEquals("ready=complete text=214 visible=58 elements=310 viewport=412x800 blank=false", shown.forLog())
    }

    @Test
    fun theSignInAgentIsACurrentChromeWithTheWebViewsVersion() {
        val real = "Mozilla/5.0 (Linux; Android 17; SM-S938B Build/X; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/150.0.7000.12 Mobile Safari/537.36"
        assertEquals("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36", modernLoginUserAgent(real))
        assertFalse(modernLoginUserAgent(real).contains("wv"))
        assertFalse(modernLoginUserAgent(real).contains("SM-S938B"))
        assertEquals(SCHULNETZ_USER_AGENT, modernLoginUserAgent(""))
        assertEquals(SCHULNETZ_USER_AGENT, modernLoginUserAgent("Chrome/9.0.1"))
    }

    @Test
    fun aServerRedirectChainThroughMicrosoftReachesTheSchoolIdp() {
        // The WebView still shows Schulnetz while Schulnetz -> Microsoft -> IdP redirects run.
        val chain = listOf(msPage)
        val idp = loginNavigationDecision("https://idp.example-school.ch/login?SAMLRequest=abc", base, schoolPage, emptySet(), true, chain)
        assertTrue(idp.allowed)
        assertEquals(LoginNavKind.FEDERATED, idp.kind)
        assertEquals("idp.example-school.ch", idp.admitsHost)
        // Without the chain the same hop is refused, as before.
        assertFalse(loginNavigationDecision("https://idp.example-school.ch/login", base, schoolPage, emptySet(), true).allowed)
    }

    @Test
    fun schulnetzStraightToAnUnknownHostStaysBlockedAndSchulnetzRulesAreUnchanged() {
        val direct = loginNavigationDecision("https://tracker.example/landing", base, schoolPage, emptySet(), true, listOf(schoolPage))
        assertFalse(direct.allowed)
        assertEquals("not-identity", direct.reason)
        assertFalse(loginNavigationDecision("https://idp.example-school.ch/", base, schoolPage, emptySet(), false, listOf(msPage)).allowed)
        assertFalse(loginNavigationDecision("$base/index.php?pageid=9999", base, msPage, emptySet(), true, listOf(msPage)).allowed)
    }
}
