package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.net.Uri
import android.os.Looper
import android.webkit.ValueCallback
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.schulnetz.MICROSOFT_SETTLE_MS
import ch.fasrv.fanotes.schulnetz.SessionProblem
import ch.fasrv.fanotes.schulnetz.WebSession
import ch.fasrv.fanotes.schulnetz.classifySchulnetzPage
import ch.fasrv.fanotes.schulnetz.isLoggedInLanding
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
 * The hidden browser that signs in again without the user. Microsoft passes the sign-in through pages
 * whose script moves on by itself (a reload, the form that hands the code back to the school). The
 * visible sign-in page simply waits for the school page; the hidden browser must do the same and never
 * report such a page as "sign in again". All pages here are synthetic.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class SilentSignInBrowserTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val executor = Executors.newSingleThreadExecutor()
    private val start = "https://www.schulnetz-ag.ch/aksa/index.php?pageid=1"
    private val microsoft = "https://login.microsoftonline.com/common/oauth2/authorize?client_id=synthetic&response_type=code"
    private val landing = "https://www.schulnetz-ag.ch/aksa/index.php?pageid=1&id=a1b2c3d4e5f60718&transid=0f1e2d"
    private val landingHtml = "<html><body><h1>Start</h1>" +
        listOf("1", "21311", "21111").joinToString("") { """<a href="index.php?pageid=$it&amp;id=a1b2c3d4e5f60718&amp;transid=0f1e2d">Seite $it</a>""" } +
        "</body></html>"
    private val handBack = """<html><head><title>Working...</title></head><body><form method="POST" name="hiddenform" action="https://www.schulnetz-ag.ch/aksa/index.php"><input type="hidden" name="code" value="synthetic-code"/></form><script>document.forms[0].submit();</script></body></html>"""
    private val prompt = """<html><head><title>Sign in to your account</title></head><body><script>var c={"pgid":"ConvergedSignIn"};</script><input type="email" name="loginfmt"></body></html>"""

    private class FakeWebView(context: Context) : WebView(context) {
        @Volatile var client: WebViewClient? = null
        val scripts = CopyOnWriteArrayList<String>()
        val loaded = CopyOnWriteArrayList<String>()
        @Volatile var bridge: Any? = null
        override fun setWebViewClient(client: WebViewClient) { this.client = client }
        override fun loadUrl(url: String) { loaded += url }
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

    /** Starts a load on a worker thread, as the refresh does, and lets the browser open its WebView. */
    private fun begin(url: String = start): Future<LoadedPage> {
        val result = executor.submit<LoadedPage> { browser.load(url) }
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (!browser.hasPendingLoad() && System.nanoTime() < deadline) Thread.sleep(2)
        assertTrue(browser.hasPendingLoad())
        // The pending slot is set before the worker posts the WebView work to the main looper, so one
        // idle() can run before that post and find nothing. Keep draining until the load arrives.
        while (view?.loaded.isNullOrEmpty() && System.nanoTime() < deadline) {
            idle()
            if (view?.loaded.isNullOrEmpty()) Thread.sleep(2)
        }
        assertEquals(listOf(url), view?.loaded)
        return result
    }

    private fun page(url: String) {
        val web = view!!
        web.client!!.onPageStarted(web, url, null)
        web.client!!.onPageFinished(web, url)
    }

    private fun captures(): List<String> = view!!.scripts.filter { it.contains("FanotesHtml.endHtml") }

    /** Answers the browser's last read with [html], the way the page's script would. */
    private fun deliver(html: String) {
        val script = captures().last()
        val nonce = Regex("""FanotesHtml\.begin\('([^']+)'\)""").find(script)!!.groupValues[1]
        val bridge = view!!.bridge!!
        fun call(name: String, vararg args: String) {
            val method = bridge.javaClass.methods.first { it.name == name && it.parameterCount == args.size }
            method.isAccessible = true
            method.invoke(bridge, *args)
        }
        call("begin", nonce)
        call("chunk", nonce, html)
        call("endHtml", nonce)
    }

    @Test fun aMicrosoftPageThatMovesOnIsNotReadAsTheResult() {
        val result = begin()
        page(microsoft)
        // Where the old browser read the page after 350 ms, the new one is still waiting.
        idle(1_000)
        assertTrue("no read while Microsoft may still move on", captures().isEmpty())
        page(landing)
        idle(400)
        assertEquals(1, captures().size)
        deliver(landingHtml)
        val loaded = result.get(5, TimeUnit.SECONDS)
        assertEquals(landing, loaded.finalUrl)
        assertTrue(isLoggedInLanding(loaded.finalUrl, loaded.body))
    }

    @Test fun theFormThatHandsTheSignInBackIsWaitedOut() {
        val result = begin()
        page(microsoft)
        idle(MICROSOFT_SETTLE_MS + 10)
        assertEquals(1, captures().size)
        // The hand-back form: still running, so no result yet and another read is planned.
        deliver(handBack)
        assertFalse(result.isDone)
        // Its POST answers, the school page loads and is the result.
        page(landing)
        idle(400)
        deliver(landingHtml)
        val loaded = result.get(5, TimeUnit.SECONDS)
        assertEquals(landing, loaded.finalUrl)
        assertEquals(SessionProblem.NONE, classifySchulnetzPage(loaded.finalUrl, loaded.body).problem)
    }

    @Test fun aMicrosoftPromptThatStaysIsReportedAfterItSettled() {
        val result = begin()
        page(microsoft)
        idle(MICROSOFT_SETTLE_MS - 500)
        assertTrue(captures().isEmpty())
        idle(600)
        deliver(prompt)
        val loaded = result.get(5, TimeUnit.SECONDS)
        assertEquals(SessionProblem.INTERACTIVE, classifySchulnetzPage(loaded.finalUrl, loaded.body).problem)
    }

    @Test fun aBlockedFrameDoesNotEndTheLoad() {
        val result = begin()
        page(microsoft)
        val frame = object : WebResourceRequest {
            override fun getUrl(): Uri = Uri.parse("https://autologon.example.invalid/sso")
            override fun isForMainFrame(): Boolean = false
            override fun isRedirect(): Boolean = false
            override fun hasGesture(): Boolean = false
            override fun getMethod(): String = "GET"
            override fun getRequestHeaders(): Map<String, String> = emptyMap()
        }
        assertTrue("the frame is blocked", view!!.client!!.shouldOverrideUrlLoading(view!!, frame))
        assertFalse("the page keeps loading", result.isDone)
        page(landing)
        idle(400)
        deliver(landingHtml)
        assertEquals(landing, result.get(5, TimeUnit.SECONDS).finalUrl)
    }

    @Test fun aReadThatTimedOutOnMicrosoftIsAFailedLoadNotASignInPrompt() {
        val loads = mutableListOf<String>()
        val client = SchulnetzClient().apply { onMainThread = { false } }
        val bundle = client.fetchWeb(
            baseUrl = "https://www.schulnetz-ag.ch/aksa",
            session = WebSession("https://www.schulnetz-ag.ch/aksa", "", "a1b2c3d4e5f60718", "0f1e2d"),
            loader = { url -> loads += url; LoadedPage(url, microsoft, 200, "", "timeout") },
        )
        assertEquals(SessionProblem.NONE, bundle.problem)
        assertEquals(0, bundle.okPages)
        assertEquals("the read stops after the start page", 1, loads.size)
        assertFalse(bundle.snapshot.readErrors.contains("Bei Schulnetz neu anmelden"))
        // A Microsoft page that settled is still the prompt it is.
        val settled = client.fetchWeb(
            baseUrl = "https://www.schulnetz-ag.ch/aksa",
            session = WebSession("https://www.schulnetz-ag.ch/aksa", "", "", ""),
            loader = { url -> LoadedPage(url, microsoft, 200, prompt) },
            signedOut = true,
        )
        assertEquals(SessionProblem.INTERACTIVE, settled.problem)
    }
}
