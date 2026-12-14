package ch.fasrv.fanotes.schulnetz

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** How a TAM sign-in went, the silent sign-in's decisions, the hidden browser's guards and the cookie hops. */
class TamSignInTest {
    private fun fixture(name: String): String =
        requireNotNull(javaClass.classLoader.getResource("tam/$name")) { name }.readText()

    private val root = "https://intranet.tam.ch/bmz"

    @Test fun theMethodOfASignInIsRecognisedFromThePagesItPassed() {
        val form = TamLoginTracker().apply { visit("https://intranet.tam.ch/bmz"); visit("https://intranet.tam.ch/bmz/") }
        assertEquals("form", form.method)
        assertEquals(emptyList(), form.hosts)
        val azure = TamLoginTracker().apply {
            visit("https://intranet.tam.ch/bmz")
            visit("https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1")
            visit("https://intranet.tam.ch/auth/azure?code=1")
            visit("https://intranet.tam.ch/bmz/")
        }
        assertEquals("azure", azure.method)
        assertEquals(emptyList(), azure.hosts)
        val oidc = TamLoginTracker().apply {
            visit("https://intranet.tam.ch/bmz")
            visit("https://intranet.tam.ch/auth/oidc?school=bmz")
            visit("https://idp.example.ch/login")
            visit("http://insecure.example.ch/x")
            visit("https://sso.example.ch/step2")
            visit("https://idp.example.ch/again")
            visit("https://intranet.tam.ch/bmz/")
        }
        assertEquals("oidc", oidc.method)
        assertEquals(listOf("idp.example.ch", "sso.example.ch"), oidc.hosts)
        assertTrue(tamSilentPossible("azure") && tamSilentPossible("oidc"))
        assertFalse(tamSilentPossible("form") || tamSilentPossible(""))
    }

    @Test fun theSilentSignInFollowsTheLinkOfItsMethod() {
        val azure = tamSilentLoginLink(fixture("login-azure.html"), "azure")!!
        assertTrue(azure.startsWith("https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id="))
        assertTrue(azure.contains("&redirect_uri=") && !azure.contains("&amp;"))
        assertEquals("https://intranet.tam.ch/auth/oidc?school=tbz&x=1", tamSilentLoginLink(fixture("login-oidc.html"), "oidc"))
        // The other way's link, the password form and a plain-http link are not followed.
        assertNull(tamSilentLoginLink(fixture("login-azure.html"), "oidc"))
        assertNull(tamSilentLoginLink(fixture("login-oidc.html"), "azure"))
        assertNull(tamSilentLoginLink(fixture("login-azure.html"), "form"))
        assertNull(tamSilentLoginLink("""<a href="http://login.microsoftonline.com/x">a</a>""", "azure"))
        assertNull(tamSilentLoginLink("""<a href="https://evil.example/login.microsoftonline.com">a</a>""", "azure"))
    }

    @Test fun theSilentSignInDecidesFromTheFinalPage() {
        val url = "https://intranet.tam.ch/bmz/"
        assertEquals(SilentOutcome.SIGNED_IN, tamSilentOutcome(url, fixture("signed-in.html"), root, null))
        // Csrf token and password field alone do not make it signed in.
        assertEquals(SilentOutcome.FAILED, tamSilentOutcome(url, fixture("login-azure.html"), root, null))
        assertEquals(SilentOutcome.INTERACTIVE, tamSilentOutcome("https://login.microsoftonline.com/common/login", "<html>Kennwort</html>", root, null))
        assertEquals(SilentOutcome.UNSETTLED, tamSilentOutcome(url, "", root, "timeout"))
        assertEquals(SilentOutcome.FAILED, tamSilentOutcome("https://intranet.tam.ch/bmz/x", "<html>Seite</html>", root, null))
    }

    @Test fun theBackgroundOrOpeningRulePicksALightOrFullRead() {
        val now = 10_000_000L
        assertTrue(tamReadLight("tam-check:tam-background", 0L, now - 3_600_000L, now))
        assertFalse(tamReadLight("tam-full:x", now - 1000, now - 3_600_000L, now))
        assertFalse(tamReadLight("pull", now - 1000, now - 3_600_000L, now))
        assertFalse(tamReadLight("sync-button", now - 1000, now - 3_600_000L, now))
        // Later weeks and appointments come only with a full read, so one is due every six hours.
        assertFalse(tamReadLight("tam-check:x", now - 1000, now - TAM_FULL_EVERY_MS, now))
        assertFalse(tamReadLight("resume", now - 1000, 0L, now))
        assertFalse(tamReadLight("settings", now - 1000, now - 3_600_000L, now))
        assertFalse(tamReadLight("after-visible-login", now - 1000, now - 3_600_000L, now))
        assertTrue(tamReadLight("resume", now - 29 * 60_000L, now - 3_600_000L, now))
        assertFalse(tamReadLight("resume", now - 31 * 60_000L, now - 3_600_000L, now))
        assertFalse(tamReadLight("resume", 0L, now - 3_600_000L, now))
    }

    @Test fun theHiddenBrowserOfATamConnectionTakesTheStoredIdentityHostsOnly() {
        val nonce = "abc"
        val tamPage = "https://intranet.tam.ch/bmz/"
        // Schulnetz connections: nothing changes, intranet.tam.ch stays refused.
        assertFalse(bridgeCallAllowed(nonce, nonce, tamPage))
        assertFalse(bridgeCallAllowed(nonce, nonce, "https://idp.example.ch/x"))
        assertTrue(bridgeCallAllowed(nonce, nonce, "https://login.microsoftonline.com/x"))
        assertTrue(bridgeCallAllowed(nonce, nonce, "https://www.schulnetz-ag.ch/aksa"))
        assertFalse(bridgeCallAllowed("x", nonce, "https://www.schulnetz-ag.ch/aksa"))
        // TAM connections: https TAM pages and the stored hosts of that connection.
        assertTrue(bridgeCallAllowed(nonce, nonce, tamPage, tam = true))
        assertFalse(bridgeCallAllowed(nonce, nonce, "http://intranet.tam.ch/bmz/", tam = true))
        assertFalse(bridgeCallAllowed(nonce, nonce, "https://intranet.tam.ch/bmz/logout", tam = true))
        assertFalse(bridgeCallAllowed(nonce, nonce, "https://idp.example.ch/x", tam = true))
        assertTrue(bridgeCallAllowed(nonce, nonce, "https://idp.example.ch/x", tam = true, identityHosts = setOf("idp.example.ch")))
        assertTrue(bridgeCallAllowed(nonce, nonce, "https://login.idp.example.ch/x", tam = true, identityHosts = setOf("idp.example.ch")))
        assertFalse(bridgeCallAllowed(nonce, nonce, "https://evilidp.example.ch/x", tam = true, identityHosts = setOf("idp.example.ch")))
        // Longer waits on a stored identity page.
        assertTrue(microsoftPageContinues("https://idp.example.ch/x", "<title>Working...</title>", setOf("idp.example.ch")))
        assertFalse(microsoftPageContinues("https://idp.example.ch/x", "<title>Working...</title>"))
    }

    private class Jar : TamCookieStore {
        val set = mutableListOf<String>()
        val sent = mutableListOf<String?>()
        var flushed = 0
        override fun get(url: String): String? = if (set.isEmpty()) null else set.joinToString("; ") { it.substringBefore(';') }
        override fun set(url: String, setCookieLine: String) { set += setCookieLine }
        override fun flush() { flushed += 1 }
    }

    @Test fun theCookiesOfEveryRedirectHopAreKeptAndSent() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "/step2").addHeader("Set-Cookie", "sturmsession=one; Path=/; HttpOnly"))
            server.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "/step3").addHeader("Set-Cookie", "school=bmz; Path=/; HttpOnly"))
            server.enqueue(MockResponse().setBody("ok"))
            server.start()
            val client = OkHttpClient.Builder().addNetworkInterceptor(TamCookieInterceptor { true }).build()
            val jar = Jar()
            client.newCall(Request.Builder().url(server.url("/start")).tag(TamCookieStore::class.java, jar).build()).execute().use { assertEquals("ok", it.body?.string()) }
            assertEquals(listOf("sturmsession=one; Path=/; HttpOnly", "school=bmz; Path=/; HttpOnly"), jar.set)
            assertTrue(jar.flushed >= 2)
            assertNull(server.takeRequest().getHeader("Cookie"))
            assertEquals("sturmsession=one", server.takeRequest().getHeader("Cookie"))
            assertEquals("sturmsession=one; school=bmz", server.takeRequest().getHeader("Cookie"))
        }
    }

    @Test fun aRedirectOffTheIntranetIsRefused() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "http://localhost.invalid/x"))
            server.start()
            val client = OkHttpClient.Builder().addNetworkInterceptor(TamCookieInterceptor { it == server.hostName }).build()
            assertFailsWith<java.io.IOException> { client.newCall(Request.Builder().url(server.url("/start")).build()).execute().close() }
        }
    }
}
