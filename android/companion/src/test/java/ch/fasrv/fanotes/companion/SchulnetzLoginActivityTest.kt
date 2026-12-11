package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Looper
import android.webkit.WebResourceRequest
import android.webkit.WebView
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.AKSA_SCHULNETZ_BASE
import ch.fasrv.fanotes.schulnetz.DeskPrefs
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration
import java.util.Collections

/**
 * The visible sign-in never leaves a dead white page: a navigation it does not open, a Schulnetz page
 * the read-only rules refuse and a page that stays blank each show a card. Synthetic URLs only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class SchulnetzLoginActivityTest {
    @get:Rule val compose = createEmptyComposeRule()

    private val lines: MutableList<String> = Collections.synchronizedList(mutableListOf())

    private val host = object : LoginHost {
        override fun log(line: String) { lines += line }
        override fun consumeOauthPermit() = true
        override fun refuse(tam: Boolean) {}
        override fun deskPrefs() = DeskPrefs()
    }

    @Before fun setUp() {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        SchulnetzLoginActivity.hostOverride = { host }
    }
    @After fun tearDown() { SchulnetzLoginActivity.hostOverride = null }

    private fun launch(): ActivityScenario<SchulnetzLoginActivity> {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val intent = Intent(app, SchulnetzLoginActivity::class.java)
            .putExtra(SchulnetzLoginActivity.EXTRA_BASE, AKSA_SCHULNETZ_BASE)
            .putExtra(SchulnetzLoginActivity.EXTRA_HOST, "www.schulnetz-ag.ch")
        return ActivityScenario.launch(intent)
    }

    private fun request(url: String, main: Boolean = true, redirect: Boolean = false) = object : WebResourceRequest {
        override fun getUrl(): Uri = Uri.parse(url)
        override fun isForMainFrame() = main
        override fun isRedirect() = redirect
        override fun hasGesture() = false
        override fun getMethod() = "GET"
        override fun getRequestHeaders(): Map<String, String> = emptyMap()
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun <T> onWeb(scenario: ActivityScenario<SchulnetzLoginActivity>, block: (SchulnetzLoginActivity, WebView) -> T): T {
        var result: Any? = null
        scenario.onActivity { activity -> result = block(activity, activity.webView!!) }
        @Suppress("UNCHECKED_CAST")
        return result as T
    }

    @Test fun `a blocked navigation shows the message with open in browser instead of a blank page`() {
        launch().use { scenario ->
            val cancelled = onWeb(scenario) { _, web ->
                assertEquals("https://www.schulnetz-ag.ch/aksa/index.php?pageid=1", shadowOf(web).lastLoadedUrl)
                shadowOf(web).webViewClient.shouldOverrideUrlLoading(web, request("https://tracker.example/landing?user=secret", redirect = true))
            }
            assertTrue("the navigation is cancelled", cancelled)
            idle()
            compose.onNodeWithTag("login-problem").assertExists()
            compose.onNodeWithText(t(R.string.login_blocked_title)).assertExists()
            compose.onNodeWithText(t(R.string.login_blocked_body, "tracker.example")).assertExists()
            compose.onNodeWithText(t(R.string.open_in_browser)).assertExists()
            compose.onNodeWithText(t(R.string.try_again)).assertExists()
            val nav = lines.single { it.startsWith("login nav ") }
            assertTrue(nav, nav.contains("host=tracker.example path=/landing allowed=false"))
            assertTrue(nav, nav.contains("redirect=true"))
            assertFalse("no query or personal data in the log: $lines", lines.any { it.contains("secret") || it.contains("user=") })
            assertTrue(lines.any { it == "login problem shown kind=blocked" })
        }
    }

    @Test fun `try again clears the message and starts the sign-in over`() {
        launch().use { scenario ->
            onWeb(scenario) { _, web -> shadowOf(web).webViewClient.shouldOverrideUrlLoading(web, request("https://tracker.example/x")) }
            idle()
            onWeb(scenario) { activity, web ->
                web.loadUrl("about:blank")
                activity.retry()
                assertNull(activity.ui.problem)
                assertEquals("https://www.schulnetz-ag.ch/aksa/index.php?pageid=1", shadowOf(web).lastLoadedUrl)
            }
            idle()
            compose.onAllNodesWithText(t(R.string.login_blocked_title)).assertCountEquals(0)
        }
    }

    @Test fun `Microsoft MFA set-up and a federated IdP open in the sign-in without a message`() {
        launch().use { scenario ->
            onWeb(scenario) { _, web ->
                val client = shadowOf(web).webViewClient
                // The sign-in moved on to Microsoft: from there, proof-up and the school's IdP are steps of the sign-in.
                web.loadUrl("https://login.microsoftonline.com/0b1c2d3e-0000-4000-8000-123456789abc/oauth2/v2.0/authorize?client_id=x")
                assertFalse(client.shouldOverrideUrlLoading(web, request("https://mysignins.microsoft.com/register?csrf=1")))
                assertFalse(client.shouldOverrideUrlLoading(web, request("https://account.activedirectory.windowsazure.com/proofup.aspx?proofup=1")))
                assertFalse(client.shouldOverrideUrlLoading(web, request("https://sts.school-idp.example/adfs/ls/?SAMLRequest=abc", redirect = true)))
            }
            idle()
            compose.onAllNodesWithText(t(R.string.login_blocked_title)).assertCountEquals(0)
            assertTrue(lines.any { it == "login federated host admitted host=sts.school-idp.example" })
            assertTrue(lines.any { it.contains("host=mysignins.microsoft.com path=/register allowed=true kind=identity") })
        }
    }

    @Test fun `a Schulnetz page the read-only rules refuse shows the message without open in browser`() {
        launch().use { scenario ->
            onWeb(scenario) { _, web ->
                val client = shadowOf(web).webViewClient
                assertTrue(client.shouldOverrideUrlLoading(web, request("https://www.schulnetz-ag.ch/aksa/index.php?pageid=9999&id=ab12cd34&transid=ef56ab78")))
                // A main-frame request the filter answers with an empty body also gets the card.
                assertNotNull(client.shouldInterceptRequest(web, request("https://www.schulnetz-ag.ch/aksa/index.php?pageid=23118")))
            }
            idle()
            compose.onNodeWithText(t(R.string.login_blocked_title)).assertExists()
            compose.onAllNodesWithText(t(R.string.open_in_browser)).assertCountEquals(0)
            assertTrue(lines.any { it.contains("reason=schulnetz-read-only") })
            assertTrue(lines.any { it.startsWith("login request blocked frame=main host=www.schulnetz-ag.ch path=/aksa/index.php rule=read-only") })
            assertFalse(lines.any { it.contains("ab12cd34") || it.contains("pageid=") })
        }
    }

    @Test fun `a page that stays blank shows page stays blank and try again switches to compatibility mode`() {
        launch().use { scenario ->
            onWeb(scenario) { _, web ->
                shadowOf(web).webViewClient.onPageStarted(web, "https://login.microsoftonline.com/common/oauth2/v2.0/authorize", null)
            }
            // No answer from the page (as in a renderer that draws nothing): the watchdog speaks up.
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(SchulnetzLoginActivity.BLANK_AFTER_MS + 4_000))
            compose.onNodeWithText(t(R.string.login_blank_title)).assertExists()
            compose.onNodeWithText(t(R.string.open_in_browser)).assertExists()
            assertTrue(lines.any { it.startsWith("login page started host=login.microsoftonline.com path=/common/oauth2/v2.0/authorize") })
            assertTrue(lines.any { it.startsWith("login probe at=watchdog") })
            onWeb(scenario) { activity, web ->
                assertEquals(ch.fasrv.fanotes.schulnetz.SCHULNETZ_USER_AGENT, web.settings.userAgentString)
                activity.retry()
                assertEquals(android.view.View.LAYER_TYPE_SOFTWARE, web.layerType)
            }
            assertTrue(lines.any { it == "login action retry kind=blank mode=compat" })
        }
    }

    @Test fun `a blank card on a slow page goes away when the page finishes with text and does not restart in compat mode`() {
        launch().use { scenario ->
            val url = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"
            onWeb(scenario) { _, web -> shadowOf(web).webViewClient.onPageStarted(web, url, null) }
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(SchulnetzLoginActivity.BLANK_AFTER_MS + 4_000))
            compose.onNodeWithText(t(R.string.login_blank_title)).assertExists()
            // The slow page finally finishes and shows readable text.
            onWeb(scenario) { _, web -> shadowOf(web).webViewClient.onPageFinished(web, url) }
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(3_000))
            onWeb(scenario) { _, web ->
                val shadow = shadowOf(web)
                assertEquals(ch.fasrv.fanotes.schulnetz.LOGIN_CONTENT_PROBE_JS, shadow.lastEvaluatedJavascript)
                shadow.lastEvaluatedJavascriptCallback.onReceiveValue("\"complete,214,58,310,412,800\"")
            }
            idle()
            // The bar's "Page stays blank?" help stays offered; the card itself is gone.
            compose.onNodeWithTag("login-problem").assertDoesNotExist()
            onWeb(scenario) { activity, web ->
                assertNull(activity.ui.problem)
                assertEquals(ch.fasrv.fanotes.schulnetz.SCHULNETZ_USER_AGENT, web.settings.userAgentString)
                assertEquals(android.view.View.LAYER_TYPE_NONE, web.layerType)
            }
            assertFalse(lines.any { it.contains("mode=compat") })
        }
    }

    @Test fun `a finished page with text never clears a blocked card`() {
        launch().use { scenario ->
            onWeb(scenario) { _, web -> shadowOf(web).webViewClient.shouldOverrideUrlLoading(web, request("https://tracker.example/x")) }
            idle()
            onWeb(scenario) { _, web -> shadowOf(web).webViewClient.onPageFinished(web, "https://www.schulnetz-ag.ch/aksa/index.php?pageid=1") }
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(3_000))
            onWeb(scenario) { _, web -> shadowOf(web).lastEvaluatedJavascriptCallback.onReceiveValue("complete,214,58,310,412,800") }
            idle()
            compose.onNodeWithText(t(R.string.login_blocked_title)).assertExists()
        }
    }

    @Test fun `the bar's page stays blank action shows the card for a page that has text but looks white`() {
        launch().use { scenario ->
            onWeb(scenario) { activity, _ ->
                activity.ui.offerBlankHelp = true
            }
            idle()
            compose.onNodeWithText(t(R.string.login_blank_title)).assertExists()
            onWeb(scenario) { activity, _ -> activity.blankHelp() }
            idle()
            compose.onNodeWithTag("login-problem").assertExists()
            compose.onNodeWithText(t(R.string.login_blank_body)).assertExists()
            assertTrue(lines.any { it.startsWith("login action blank-help host=www.schulnetz-ag.ch path=/aksa/index.php") })
        }
    }

    @Test fun `the opening line names the WebView, the mode and the agent but no URL query`() {
        launch().use { _ ->
            val open = lines.single { it.startsWith("login open ") }
            assertTrue(open, open.contains("provider=schulnetz view=false slot=primary profile=false mode=normal"))
            assertTrue(open, open.contains("start=/aksa/index.php"))
            assertTrue(open, open.contains("ua=shared:131"))
            assertFalse(open, open.contains("pageid"))
        }
    }

}
