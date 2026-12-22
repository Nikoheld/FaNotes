package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.os.Looper
import android.webkit.ValueCallback
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit

/**
 * SchulnetzBrowser.loadLight: a same-origin fetch once a school session is open, one navigation when the answer is
 * not a usable school page. Robolectric's WebView runs no JavaScript, so the fetch itself is only checked as a script
 * (its options) and its answer is delivered through the bridge the way the script would. All pages are synthetic.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class LightReadBrowserTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val executor = Executors.newSingleThreadExecutor()
    private val root = "https://www.schulnetz-ag.ch/aksa"
    private val ids = "id=a1b2c3d4e5f60718&transid=0f1e2d"
    private val start = "$root/index.php?pageid=1"
    private val landing = "$root/index.php?pageid=1&$ids"
    private val grades = "$root/index.php?pageid=21311&$ids"
    private val schoolPage = "<html><body><h1>Seite</h1>" + listOf("1", "21311", "21111").joinToString("") {
        """<a href="index.php?pageid=$it&amp;$ids">Seite $it</a>"""
    } + "</body></html>"
    private val loginPage = "<html><body><form action=\"loginto.php?mode=5\"><p>Inaktivitätslimit überschritten</p></form></body></html>"

    private class FakeWebView(context: Context) : WebView(context) {
        @Volatile var client: WebViewClient? = null
        @Volatile var location: String? = null
        val scripts = CopyOnWriteArrayList<String>()
        val loaded = CopyOnWriteArrayList<String>()
        @Volatile var bridge: Any? = null
        override fun setWebViewClient(client: WebViewClient) { this.client = client }
        override fun loadUrl(url: String) { loaded += url }
        override fun getUrl(): String? = location
        override fun evaluateJavascript(script: String, resultCallback: ValueCallback<String>?) { scripts += script }
        override fun addJavascriptInterface(target: Any, name: String) { bridge = target }
        override fun stopLoading() {}
    }

    private var view: FakeWebView? = null
    private val browser = SchulnetzBrowser(context, SchulnetzLog(context.cacheDir)).also { browser ->
        browser.webViewFactory = { FakeWebView(it).also { created -> view = created } }
    }

    @After fun tearDown() {
        browser.dispose()
        shadowOf(Looper.getMainLooper()).idle()
        executor.shutdownNow()
    }

    private fun idle(ms: Long = 0) {
        if (ms > 0) shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms)) else shadowOf(Looper.getMainLooper()).idle()
    }

    private fun pumpUntil(what: String, condition: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (!condition() && System.nanoTime() < deadline) {
            idle()
            if (!condition()) Thread.sleep(2)
        }
        assertTrue("timed out waiting for $what", condition())
    }

    private fun fetchScripts() = view!!.scripts.filter { it.contains("fetch(") }
    private fun captures() = view!!.scripts.filter { it.contains("FanotesHtml.endHtml") }

    private fun call(name: String, vararg args: String) {
        val bridge = view!!.bridge!!
        val method = bridge.javaClass.methods.first { it.name == name && it.parameterCount == args.size }
        method.isAccessible = true
        method.invoke(bridge, *args)
    }

    /** The page finishes loading and its capture runs, as after a navigation. */
    private fun landOn(url: String, html: String) {
        val web = view!!
        web.location = url
        web.client!!.onPageStarted(web, url, null)
        web.client!!.onPageFinished(web, url)
        val before = captures().size
        idle(400)
        pumpUntil("capture") { captures().size > before || run { idle(400); captures().size > before } }
        val nonce = Regex("""FanotesHtml\.begin\('([^']+)'\)""").find(captures().last())!!.groupValues[1]
        call("begin", nonce)
        call("chunk", nonce, html)
        call("endHtml", nonce)
    }

    private fun nonceOf(script: String) = Regex("""var gen = "([^"]+)"""").find(script)!!.groupValues[1]

    private fun answerFetch(status: Int, url: String, body: String) = call("deliverFetch", nonceOf(fetchScripts().last()), status.toString(), url, body)

    /** Opens a school session the way a read does: the start page is navigated. */
    private fun openSession() {
        val result = executor.submit<LoadedPage> { browser.load(start) }
        pumpUntil("start navigation") { view?.loaded?.contains(start) == true }
        landOn(landing, schoolPage)
        assertEquals(landing, result.get(5, TimeUnit.SECONDS).finalUrl)
    }

    private fun light(url: String): Future<LoadedPage> = executor.submit<LoadedPage> { browser.loadLight(url) }

    @Test fun aFetchedPageNeedsNoNavigation() {
        openSession()
        val result = light(grades)
        pumpUntil("fetch script") { fetchScripts().isNotEmpty() }
        val script = fetchScripts().single()
        assertTrue(script.contains("redirect:'manual'"))
        assertTrue(script.contains("cache:'no-store'"))
        assertTrue(script.contains("method:'GET'"))
        // The Referer is the school root, as the server part sends.
        assertTrue(script.replace("\\/", "/").contains("referrer:\"$root/\""))
        answerFetch(200, grades, schoolPage)
        val page = result.get(5, TimeUnit.SECONDS)
        assertEquals(schoolPage, page.body)
        assertEquals(grades, page.finalUrl)
        assertEquals("no second page load", listOf(start), view!!.loaded.toList())
    }

    @Test fun aRedirectIsNotFollowedAndNavigatesExactlyOnce() {
        openSession()
        val result = light(grades)
        pumpUntil("fetch script") { fetchScripts().isNotEmpty() }
        // redirect:'manual' answers a redirect (to the login, a logout or a foreign host) as status 0 without a body.
        answerFetch(0, grades, "")
        pumpUntil("fallback navigation") { view!!.loaded.size == 2 }
        assertEquals(grades, view!!.loaded.last())
        landOn(grades, schoolPage)
        assertEquals(schoolPage, result.get(5, TimeUnit.SECONDS).body)
        assertEquals("one fetch only", 1, fetchScripts().size)
        assertEquals("one navigation only", 2, view!!.loaded.size)
    }

    @Test fun aLoginPageAnsweredWithStatus200NavigatesOnce() {
        openSession()
        val result = light(grades)
        pumpUntil("fetch script") { fetchScripts().isNotEmpty() }
        answerFetch(200, grades, loginPage)
        pumpUntil("fallback navigation") { view!!.loaded.size == 2 }
        // The navigated page is whatever it is, a sign-in problem included: it is the result and nothing retries.
        landOn("$root/loginto.php?mode=2", loginPage)
        assertEquals("$root/loginto.php?mode=2", result.get(5, TimeUnit.SECONDS).finalUrl)
        assertEquals(1, fetchScripts().size)
        assertEquals(2, view!!.loaded.size)
    }

    @Test fun anAnswerFromAnotherHostNavigatesOnce() {
        openSession()
        val result = light(grades)
        pumpUntil("fetch script") { fetchScripts().isNotEmpty() }
        answerFetch(200, "https://login.microsoftonline.com/common/oauth2/authorize?pageid=21311", schoolPage)
        pumpUntil("fallback navigation") { view!!.loaded.size == 2 }
        landOn(grades, schoolPage)
        assertEquals(grades, result.get(5, TimeUnit.SECONDS).finalUrl)
        assertEquals(1, fetchScripts().size)
    }

    @Test fun aNetworkErrorNavigatesOnce() {
        openSession()
        val result = light(grades)
        pumpUntil("fetch script") { fetchScripts().isNotEmpty() }
        call("fail", nonceOf(fetchScripts().last()), "Failed to fetch")
        pumpUntil("fallback navigation") { view!!.loaded.size == 2 }
        landOn(grades, schoolPage)
        assertEquals(schoolPage, result.get(5, TimeUnit.SECONDS).body)
        assertEquals(1, fetchScripts().size)
    }

    @Test fun withoutAnOpenSessionTheFirstPageIsNavigated() {
        val result = light(grades)
        pumpUntil("navigation") { view?.loaded?.contains(grades) == true }
        assertTrue("no fetch without an open school document", fetchScripts().isEmpty())
        landOn(grades, schoolPage)
        assertEquals(schoolPage, result.get(5, TimeUnit.SECONDS).body)
    }

    @Test fun theStartPageAndTheSignInStayNavigationsEvenInAnOpenSession() {
        openSession()
        val result = light(start)
        pumpUntil("navigation") { view!!.loaded.size == 2 }
        assertTrue(fetchScripts().isEmpty())
        landOn(landing, schoolPage)
        result.get(5, TimeUnit.SECONDS)
        val login = light("$root/loginto.php?mode=5")
        pumpUntil("login navigation") { view!!.loaded.size == 3 }
        assertTrue(fetchScripts().isEmpty())
        landOn("$root/loginto.php?mode=5", loginPage)
        login.get(5, TimeUnit.SECONDS)
    }

    @Test fun aLogoutUrlIsNeverLoaded() {
        openSession()
        val page = executor.submit<LoadedPage> { browser.loadLight("$root/index.php?pageid=9999&$ids") }.get(5, TimeUnit.SECONDS)
        assertEquals("logout-blocked", page.error)
        assertTrue(fetchScripts().isEmpty())
        assertEquals(1, view!!.loaded.size)
    }

    @Test fun imagesAreBlockedOnlyForPlainSchoolPages() {
        openSession()
        assertFalse("the start page may run the sign-in chain: images stay on", view!!.settings.blockNetworkImage)
        val result = executor.submit<LoadedPage> { browser.load(grades) }
        pumpUntil("navigation") { view!!.loaded.size == 2 }
        assertTrue(view!!.settings.blockNetworkImage)
        landOn(grades, schoolPage)
        result.get(5, TimeUnit.SECONDS)
    }
}
