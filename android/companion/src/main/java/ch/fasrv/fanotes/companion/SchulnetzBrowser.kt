package ch.fasrv.fanotes.companion

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import ch.fasrv.fanotes.schulnetz.SessionProblem
import ch.fasrv.fanotes.schulnetz.MICROSOFT_SETTLE_MS
import ch.fasrv.fanotes.schulnetz.LIGHT_FETCH_BUDGET_S
import ch.fasrv.fanotes.schulnetz.SIGN_IN_LOAD_BUDGET_S
import ch.fasrv.fanotes.schulnetz.bridgeCallAllowed
import ch.fasrv.fanotes.schulnetz.capturePauseMs
import ch.fasrv.fanotes.schulnetz.classifySchulnetzPage
import ch.fasrv.fanotes.schulnetz.cookieNames
import ch.fasrv.fanotes.schulnetz.isForcedLogoutUrl
import ch.fasrv.fanotes.schulnetz.isMicrosoftLoginHost
import ch.fasrv.fanotes.schulnetz.lightFetchRejection
import ch.fasrv.fanotes.schulnetz.lightReadMayFetch
import ch.fasrv.fanotes.schulnetz.mayRunSignIn
import ch.fasrv.fanotes.schulnetz.microsoftPageContinues
import ch.fasrv.fanotes.schulnetz.newBridgeNonce
import ch.fasrv.fanotes.schulnetz.pageToken
import ch.fasrv.fanotes.schulnetz.redactSchulnetzSecrets
import ch.fasrv.fanotes.schulnetz.tableCount
import ch.fasrv.fanotes.schulnetz.tamIdentityHostAllowed
import ch.fasrv.fanotes.schulnetz.usableSchoolPage
import ch.fasrv.fanotes.schulnetz.webReadAllowed
import org.json.JSONObject
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.NetworkInterface
import java.net.URI
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

data class LoadedPage(
    val requestedUrl: String,
    val finalUrl: String,
    val status: Int,
    val body: String,
    val error: String? = null,
    val note: String = "",
)

/**
 * One WebView for every schulNetz read. The session cookie is IP-bound, so pages
 * must use the same WebView stack as the login instead of a second HTTP client.
 */
/** The headless browser of one connection. [slot] picks its WebView profile (its own cookie jar). */
class SchulnetzBrowser(context: Context, private val log: SchulnetzLog, private val profileSlot: String = ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT) {
    private val app = context.applicationContext
    private val webHandler = Handler(Looper.getMainLooper())
    private val generation = AtomicInteger()
    private var web: WebView? = null
    internal var webViewFactory: (Context) -> WebView = { WebView(it) }
    @Volatile private var pending: Slot? = null
    /** A TAM connection's browser: https intranet pages and its stored identity hosts are allowed too (default: Schulnetz only). */
    @Volatile private var tam = false
    @Volatile private var identityHosts: Set<String> = emptySet()

    /** Sets the TAM rules for this browser instance; [hosts] are the identity providers its sign-in passed. */
    fun configureTam(enabled: Boolean, hosts: Set<String> = emptySet()) {
        tam = enabled
        identityHosts = hosts
    }

    /** True when the last page this browser delivered was a usable school page: a light fetch may run in its document. */
    @Volatile private var lastUsable = false
    /** The last school page a read opened, by navigation or fetch: the Referer a browser would send for a scheduler call. */
    @Volatile private var openPage = ""

    fun load(url: String): LoadedPage = read(url, light = false)

    /**
     * Like [load], but the plain page HTML comes from a same-origin fetch() when a school session is open (see
     * LightRead.kt for the decision). Anything else, and one failed fetch, is a normal [navigate].
     */
    fun loadLight(url: String): LoadedPage = read(url, light = true)

    private fun read(url: String, light: Boolean): LoadedPage {
        val started = System.nanoTime()
        val mainThread = Looper.myLooper() == Looper.getMainLooper()
        val kind = if (url.contains("pageid=22202")) "stundenplan" else "page"
        log.info("load begin kind=$kind page=${pageToken(url)} mainThread=$mainThread thread=${Thread.currentThread().name}")
        if (isForcedLogoutUrl(url)) {
            log.info("refused logout page=${pageToken(url)}")
            return LoadedPage(url, url, 0, "", "logout-blocked")
        }
        if (mainThread) {
            log.info("load end kind=$kind error=main-thread durationMs=0 timeout=false cancelled=true mainThread=true")
            return LoadedPage(url, url, 0, "", "main-thread")
        }
        val document = url.contains("scheduler_processor.php") || url.lowercase().contains(".ics")
        val page = when {
            document -> fetchDocument(url)
            light -> fetchPage(url)
            else -> navigate(url)
        }
        if (!document) {
            lastUsable = usableSchoolPage(page.finalUrl.ifBlank { url }, page.body, page.error)
            if (lastUsable) openPage = page.finalUrl.ifBlank { url }
        }
        val duration = (System.nanoTime() - started) / 1_000_000
        val timedOut = page.error == "timeout"
        val cancelled = page.error == "cancelled" || page.error == "render-process-gone" || page.error == "main-thread"
        log.info("load end kind=$kind page=${pageToken(page.finalUrl.ifBlank { url })} status=${page.status} bytes=${page.body.length} tables=${tableCount(page.body)} durationMs=$duration timeout=$timedOut cancelled=$cancelled mainThread=false error=${page.error.orEmpty()}")
        log.info(describe(url, page))
        return page
    }

    /**
     * Loads [url], runs [script] in the page (for example expanding collapsed grid rows, which makes
     * the page load their content), and reads the page [settleMs] later.
     */
    fun loadAfterScript(url: String, script: String, settleMs: Long): LoadedPage {
        if (Looper.myLooper() == Looper.getMainLooper()) return LoadedPage(url, url, 0, "", "main-thread")
        val landed = navigate(url)
        if (landed.error != null || landed.body.isBlank()) return landed
        val slot = open(url)
        val js = """
            (function(){
              var gen = ${JSONObject.quote(slot.nonce)};
              try { $script } catch (e) {}
              setTimeout(function(){
                window.FanotesHtml.deliverFetch(String(gen), "200", String(location.href), document.documentElement ? document.documentElement.outerHTML : "");
              }, ${settleMs.coerceIn(200L, 8_000L)});
            })()
        """.trimIndent()
        webHandler.post {
            if (slot.generation != generation.get() || slot.done.get()) return@post
            ensure().evaluateJavascript(js, null)
        }
        return await(slot, url)
    }

    private fun navigate(url: String): LoadedPage {
        val slot = open(url)
        webHandler.post {
            if (slot.generation != generation.get() || slot.done.get()) return@post
            val view = ensure()
            view.webViewClient = client(slot, url)
            // Images of a plain school page are never read. Never for a load that may run the sign-in chain.
            view.settings.blockNetworkImage = webReadAllowed(url) && !mayRunSignIn(url)
            view.loadUrl(url)
        }
        return await(slot, url)
    }

    /**
     * One school page as a plain GET from the open school document. Never a navigation, so no sub-resources and no
     * capture delay. redirect:'manual': a redirect (login, logout, another host) is not followed, because a fetch does
     * not pass shouldOverrideUrlLoading and a followed logout redirect would log out; it arrives as an opaque redirect
     * and is rejected, which costs one navigation (the guarded path) instead of a blind request chain. The Referer is
     * the school root, like the server part sends. cache:'no-store': a cached page would carry an old transid.
     *
     * At most one fallback navigation, only for an unusable answer. The fetched answer is dropped whole: its transid is
     * never adopted (SchulnetzClient adopts from the page it is handed), so a GET that minted a transid the caller never
     * saw is simply replaced by the newer one the navigation mints.
     */
    private fun fetchPage(url: String): LoadedPage {
        val document = currentUrl()
        if (!lightReadMayFetch(url, document, lastUsable)) {
            log.info("light skipped page=${pageToken(url)} usable=$lastUsable document=${pageToken(document)}")
            return navigate(url)
        }
        val root = runCatching { URI(url) }.getOrNull()?.let { "${it.scheme}://${it.host}${it.path.substringBeforeLast('/', "")}/" }.orEmpty()
        val slot = open(url)
        val abortMs = (LIGHT_FETCH_BUDGET_S - 3) * 1000
        val script = """
            (function(){
              var target = ${JSONObject.quote(url)};
              var gen = ${JSONObject.quote(slot.nonce)};
              var guard = new AbortController();
              var timer = setTimeout(function(){ guard.abort(); }, $abortMs);
              fetch(target, {method:'GET', credentials:'include', redirect:'manual', cache:'no-store', referrer:${JSONObject.quote(root)}, signal:guard.signal, headers:{'Accept':'text/html'}})
                .then(function(r){ return r.text().then(function(body){ return {status:r.status, url:r.url || target, body:body}; }); })
                .then(function(x){ clearTimeout(timer); window.FanotesHtml.deliverFetch(String(gen), String(x.status), String(x.url), String(x.body)); })
                .catch(function(e){ clearTimeout(timer); window.FanotesHtml.fail(String(gen), String(e && e.message || e)); });
            })()
        """.trimIndent()
        webHandler.post {
            if (slot.generation != generation.get() || slot.done.get()) return@post
            ensure().evaluateJavascript(script, null)
        }
        val fetched = await(slot, url, LIGHT_FETCH_BUDGET_S)
        if (fetched.error == "cancelled") return fetched
        val why = lightFetchRejection(url, fetched.finalUrl.ifBlank { url }, fetched.status, fetched.error, fetched.body)
        if (why == null) {
            log.info("light fetch ok page=${pageToken(url)} status=${fetched.status} bytes=${fetched.body.length}")
            return fetched
        }
        log.info("light fetch fallback reason=$why page=${pageToken(url)} status=${fetched.status}")
        return navigate(url)
    }

    /**
     * The one request that changes something in schulNetz: an Agenda type toggle link of page 22202 (its GET flips a
     * stored per-user preference). Only SchulnetzClient's toggle path calls this, after agendaToggleAllowed; here the
     * URL shape is checked again. Sent as a fetch from the open school page, never as a navigation: the WebView never
     * holds the toggle URL, so no reload or history step can send it a second time. One attempt; a redirect is not
     * followed (the caller then reads the plain page and looks at the state).
     */
    fun toggle(url: String): LoadedPage {
        if (!ch.fasrv.fanotes.schulnetz.agendaToggleShapeAllowed(url)) {
            log.info("refused agenda-toggle")
            return LoadedPage(url, url, 0, "", "blocked")
        }
        if (Looper.myLooper() == Looper.getMainLooper()) return LoadedPage(url, url, 0, "", "main-thread")
        val target = runCatching { URI(url) }.getOrNull()
        // Only from a school page of the same host, which the read just loaded; never a navigation to get there.
        if (!runCatching { URI(currentUrl()).host }.getOrNull().equals(target?.host, true)) return LoadedPage(url, url, 0, "", "no-page")
        val slot = open(url)
        val script = """
            (function(){
              var target = ${JSONObject.quote(url)};
              var gen = ${JSONObject.quote(slot.nonce)};
              fetch(target, {credentials:'include', redirect:'manual', cache:'no-store', headers:{'Accept':'text/html'}})
                .then(function(r){ return r.text().then(function(body){ return {status:r.status, url:r.url, body:body}; }); })
                .then(function(x){ window.FanotesHtml.deliverFetch(String(gen), String(x.status), String(x.url), String(x.body)); })
                .catch(function(e){ window.FanotesHtml.fail(String(gen), String(e && e.message || e)); });
            })()
        """.trimIndent()
        webHandler.post {
            if (slot.generation != generation.get() || slot.done.get()) return@post
            ensure().evaluateJavascript(script, null)
        }
        val page = await(slot, url)
        log.info("agenda-toggle end status=${page.status} bytes=${page.body.length} error=${page.error.orEmpty()}")
        return page
    }

    /**
     * A TAM connection only: fills the school's password form of the page this browser shows (the login page
     * [root] just landed on) with the saved [user] and [password] and sends it, then reads the page it ends on.
     * Never logs the values; the script is built by [tamPasswordSubmitScript].
     */
    fun submitTamPassword(root: String, user: String, password: String): LoadedPage {
        if (Looper.myLooper() == Looper.getMainLooper()) return LoadedPage(root, root, 0, "", "main-thread")
        if (!tam) return LoadedPage(root, root, 0, "", "blocked")
        val here = runCatching { URI(currentUrl()) }.getOrNull()
        if (here == null || !here.scheme.equals("https", true) || !here.host.equals(ch.fasrv.fanotes.schulnetz.TAM_HOST, true)) {
            return LoadedPage(root, root, 0, "", "no-page")
        }
        val slot = open(root)
        val script = tamPasswordSubmitScript(slot.nonce, ch.fasrv.fanotes.schulnetz.tamSlug(root), user, password)
        webHandler.post {
            if (slot.generation != generation.get() || slot.done.get()) return@post
            val view = ensure()
            // The page the form leads to finishes this slot.
            view.webViewClient = client(slot, root)
            view.evaluateJavascript(script, null)
        }
        val raw = await(slot, root)
        val page = when {
            // The script refused (no matching form, another page): nothing was sent, and no old page is an answer.
            raw.error?.startsWith("tam-password-") == true -> raw.copy(body = "")
            // A late event of the old login page was read instead of TAM's answer.
            raw.body.contains(TAM_SUBMITTED_MARK) -> raw.copy(body = "", error = "stale-page")
            else -> raw
        }
        log.info("tam password form answered status=${page.status} bytes=${page.body.length} error=${page.error.orEmpty()} final=${pageToken(page.finalUrl)}")
        return page
    }

    private fun fetchDocument(url: String): LoadedPage {
        val target = runCatching { URI(url) }.getOrNull()
        val origin = if (target?.host.isNullOrBlank()) url else "https://${target.host}/aksa/"
        val current = currentUrl()
        val currentHost = runCatching { URI(current).host }.getOrNull()
        if (!currentHost.equals(target?.host, true)) {
            val landed = navigate(origin)
            val problem = classifySchulnetzPage(landed.finalUrl, landed.body).problem
            if (problem != SessionProblem.NONE) return landed
        }
        val slot = open(url)
        val quoted = JSONObject.quote(url)
        // The page a browser would have open: after a light fetch the document is an older page than the last one opened.
        val opened = openPage
        val referrer = if (opened.isNotBlank() && runCatching { URI(opened).host }.getOrNull().equals(target?.host, true)) ", referrer:${JSONObject.quote(opened)}" else ""
        val script = """
            (function(){
              var target = $quoted;
              var gen = ${JSONObject.quote(slot.nonce)};
              fetch(target, {credentials:'include', redirect:'follow'$referrer, headers:{'Accept':'text/xml,text/calendar,text/plain,*/*'}})
                .then(function(r){ return r.text().then(function(body){ return {status:r.status, url:r.url, body:body}; }); })
                .then(function(x){ window.FanotesHtml.deliverFetch(String(gen), String(x.status), String(x.url), String(x.body)); })
                .catch(function(e){ window.FanotesHtml.fail(String(gen), String(e && e.message || e)); });
            })()
        """.trimIndent()
        webHandler.post {
            if (slot.generation != generation.get() || slot.done.get()) return@post
            ensure().evaluateJavascript(script, null)
        }
        val fetched = await(slot, url)
        if (fetched.error != null && fetched.error != "cancelled" && fetched.body.isBlank()) return navigate(url)
        return fetched
    }

    @Synchronized
    private fun open(url: String): Slot {
        pending?.let { old ->
            if (old.done.compareAndSet(false, true)) {
                old.page = LoadedPage(old.requested, old.finalUrl.ifBlank { old.requested }, old.status, "", "cancelled")
                old.latch.countDown()
                log.info("load cancelled page=${pageToken(old.requested)}")
            }
        }
        val slot = Slot(generation.incrementAndGet(), url, newBridgeNonce())
        pending = slot
        return slot
    }

    /** Seconds a load may take. A load that may run the Microsoft sign-in chain gets longer. */
    private fun budget(url: String): Long = when {
        // A school-year answer is about 2 MB and the server needs a moment to build it.
        url.contains("scheduler_processor") -> 30L
        url.contains("pageid=22202") -> 12L
        mayRunSignIn(url) -> SIGN_IN_LOAD_BUDGET_S
        // A TAM sign-in page runs the Microsoft or central-login chain too.
        tam && (url.startsWith("https://${ch.fasrv.fanotes.schulnetz.TAM_HOST}") || tamIdentityHostAllowed(runCatching { URI(url).host }.getOrNull().orEmpty(), identityHosts)) -> SIGN_IN_LOAD_BUDGET_S
        else -> 25L
    }

    /**
     * Reads the page [delayMs] from now, unless another page started or finished loading meanwhile:
     * that page schedules its own read. A Microsoft page that only hands over (its script moves on)
     * is therefore never read as the result while the chain is still running.
     */
    private fun scheduleCapture(slot: Slot, delayMs: Long) {
        val epoch = slot.epoch.get()
        webHandler.postDelayed({
            if (slot.generation != generation.get() || slot.done.get()) return@postDelayed
            if (slot.epoch.get() != epoch) return@postDelayed
            web?.evaluateJavascript(CAPTURE_JS.replace("GEN", slot.nonce), null)
        }, delayMs)
    }

    private fun await(slot: Slot, url: String, seconds: Long = budget(url)): LoadedPage {
        val completed = try {
            slot.latch.await(seconds, TimeUnit.SECONDS)
        } catch (e: InterruptedException) {
            cancel(slot, "cancelled")
            throw e
        }
        if (!completed) cancel(slot, "timeout")
        return slot.page ?: LoadedPage(url, url, 0, "", "empty")
    }

    @Synchronized
    private fun cancel(slot: Slot, reason: String) {
        if (!slot.done.compareAndSet(false, true)) return
        slot.page = LoadedPage(slot.requested, slot.finalUrl.ifBlank { slot.requested }, slot.status, "", reason)
        slot.latch.countDown()
        webHandler.post { if (generation.get() == slot.generation) web?.stopLoading() }
        log.info("load $reason page=${pageToken(slot.requested)}")
    }

    @Synchronized
    private fun finish(slot: Slot, page: LoadedPage) {
        if (slot.generation != generation.get()) return
        if (!slot.done.compareAndSet(false, true)) return
        slot.page = page
        slot.latch.countDown()
        webHandler.post { runCatching { SchoolCookies.manager(profileSlot).flush() } }
    }

    internal fun hasPendingLoad(): Boolean = pending?.done?.get() == false

    /** Cancel queued work before destroying the browser on its owning thread. */
    @Synchronized
    internal fun dispose() {
        pending?.let { cancel(it, "cancelled") }
        generation.incrementAndGet()
        pending = null
        webHandler.post {
            web?.let { view ->
                web = null
                view.stopLoading()
                view.destroy()
            }
        }
    }

    private fun client(slot: Slot, requested: String) = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val target = request.url?.toString().orEmpty()
            // A frame inside the page (Microsoft's own SSO probes, embedded widgets) is blocked when it
            // is not allowed, but it does not end the page's load.
            if (!request.isForMainFrame) {
                val blocked = isForcedLogoutUrl(target) || !navigationAllowed(target, tam, identityHosts)
                if (blocked) log.info("blocked frame navigation host=${runCatching { URI(target).host }.getOrNull().orEmpty()}")
                return blocked
            }
            if (isForcedLogoutUrl(target)) {
                log.info("blocked logout navigation url=${redactSchulnetzSecrets(target)}")
                finish(slot, LoadedPage(requested, target, 0, "", "logout-blocked"))
                return true
            }
            // The sign-in chain keeps every resource it asks for.
            if (isMicrosoftLoginHost(runCatching { URI(target).host }.getOrNull().orEmpty())) view.settings.blockNetworkImage = false
            if (!navigationAllowed(target, tam, identityHosts)) {
                log.info("blocked navigation url=${redactSchulnetzSecrets(target)}")
                finish(slot, LoadedPage(requested, target, 0, "", "navigation-blocked"))
                return true
            }
            return false
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
            if (request.isForMainFrame) slot.status = errorResponse.statusCode
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) {
                slot.error = error.description?.toString() ?: "network"
                log.info("main-frame error status=${error.errorCode} url=${redactSchulnetzSecrets(request.url?.toString().orEmpty())}")
            }
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            if (slot.generation != generation.get() || slot.done.get()) return
            // A new page replaces the one a pending read waits for.
            slot.epoch.incrementAndGet()
        }

        override fun onPageFinished(view: WebView, finished: String) {
            if (slot.generation != generation.get() || slot.done.get()) return
            slot.finalUrl = finished
            slot.epoch.incrementAndGet()
            val token = slot.bumps.incrementAndGet()
            val timetable = slot.requested.contains("pageid=22202")
            if (timetable && token > 3) {
                log.info("stundenplan navigation cancelled after=$token")
                view.stopLoading()
                finish(slot, LoadedPage(slot.requested, finished, slot.status, "", "cancelled"))
                return
            }
            // A Microsoft page gets seconds, not milliseconds: its script may still reload or submit.
            val identityPage = tam && tamIdentityHostAllowed(runCatching { URI(finished).host }.getOrNull().orEmpty(), identityHosts)
            scheduleCapture(slot, if (identityPage) MICROSOFT_SETTLE_MS else capturePauseMs(finished, timetable))
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            log.info("render process gone crashed=${detail.didCrash()} page=${pageToken(slot.requested)}")
            finish(slot, LoadedPage(slot.requested, slot.finalUrl.ifBlank { slot.requested }, 0, "", "render-process-gone"))
            webHandler.post {
                if (web === view) {
                    web = null
                    view.destroy()
                }
            }
            return true
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun ensure(): WebView {
        check(Looper.myLooper() == Looper.getMainLooper())
        web?.let { return it }
        val created = webViewFactory(app)
        // Before anything loads: a further connection reads in its own profile.
        SchoolCookies.bind(created, profileSlot)
        prepareWebView(created, profileSlot)
        created.addJavascriptInterface(Bridge(), "FanotesHtml")
        web = created
        return created
    }

    /** Destroys this browser's WebView (a removed connection), so its profile can be deleted. */
    fun close() {
        webHandler.post {
            web?.let { runCatching { it.stopLoading(); it.destroy() } }
            web = null
        }
    }

    private fun currentUrl(): String {
        if (Looper.myLooper() == Looper.getMainLooper()) return web?.url.orEmpty()
        val latch = CountDownLatch(1)
        val box = arrayOf("")
        webHandler.post {
            box[0] = web?.url.orEmpty()
            latch.countDown()
        }
        latch.await(2, TimeUnit.SECONDS)
        return box[0]
    }

    private fun describe(requested: String, page: LoadedPage): String {
        val names = runCatching { cookieNames(SchoolCookies.manager(profileSlot).getCookie(page.finalUrl.ifBlank { requested }).orEmpty()) }.getOrDefault(emptyList())
        val classified = classifySchulnetzPage(page.finalUrl.ifBlank { requested }, page.body)
        return "load status=${page.status} rule=${classified.rule} class=${classified.problem} bytes=${page.body.length} tables=${tableCount(page.body)} family=${localAddressFamily()} cookieNames=${names.joinToString("|")} error=${page.error.orEmpty()} page=${pageToken(requested)} final=${pageToken(page.finalUrl)}"
    }

    private inner class Bridge {
        private val buffer = StringBuilder()

        @JavascriptInterface
        fun begin(gen: String) {
            if (!same(gen)) return
            buffer.setLength(0)
        }

        @JavascriptInterface
        fun chunk(gen: String, part: String) {
            if (!same(gen)) return
            buffer.append(part)
        }

        @JavascriptInterface
        fun note(gen: String, value: String) {
            if (!same(gen)) return
            pending?.note = value
        }

        @JavascriptInterface
        fun endHtml(gen: String) {
            val slot = pending ?: return
            if (!same(gen)) return
            val url = slot.finalUrl.ifBlank { slot.requested }
            val html = buffer.toString()
            // The form that hands the sign-in back to the school submits itself: wait for the school page.
            if (microsoftPageContinues(url, html, if (tam) identityHosts else emptySet())) {
                log.info("microsoft page continues page=${pageToken(url)} waitMs=$MICROSOFT_SETTLE_MS")
                scheduleCapture(slot, MICROSOFT_SETTLE_MS)
                return
            }
            finish(slot, LoadedPage(slot.requested, url, slot.status, html, slot.error, slot.note))
        }

        @JavascriptInterface
        fun deliverFetch(gen: String, status: String, finalUrl: String, body: String) {
            val slot = pending ?: return
            if (!same(gen)) return
            finish(slot, LoadedPage(slot.requested, finalUrl, status.toIntOrNull() ?: 0, body, null))
        }

        @JavascriptInterface
        fun fail(gen: String, message: String) {
            val slot = pending ?: return
            if (!same(gen)) return
            log.info("capture failed ${redactSchulnetzSecrets(message)}")
            finish(slot, LoadedPage(slot.requested, slot.finalUrl.ifBlank { slot.requested }, slot.status, buffer.toString(), message))
        }

        private fun same(gen: String): Boolean {
            val slot = pending ?: return false
            val page = slot.finalUrl.ifBlank { slot.requested }
            return bridgeCallAllowed(gen, slot.nonce, page, tam, identityHosts)
        }
    }

    private class Slot(val generation: Int, val requested: String, val nonce: String) {
        val latch = CountDownLatch(1)
        val done = AtomicBoolean(false)
        val bumps = AtomicInteger()
        /** Counts page starts and finishes; a scheduled read runs only when nothing moved since. */
        val epoch = AtomicInteger()
        @Volatile var status: Int = 200
        @Volatile var finalUrl: String = ""
        @Volatile var error: String? = null
        @Volatile var note: String = ""
        @Volatile var page: LoadedPage? = null
    }

    companion object {
        private const val CAPTURE_JS = """
            (function(){
              try {
                var html = document.documentElement ? document.documentElement.outerHTML : '';
                var note = '';
                try {
                  function z(n){ return (n < 10 ? '0' : '') + n; }
                  function fmt(d){
                    if (!d || !d.getFullYear) return String(d || '');
                    return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + ' ' + z(d.getHours()) + ':' + z(d.getMinutes());
                  }
                  var found = '';
                  var scripts = document.getElementsByTagName('script');
                  for (var s = 0; s < scripts.length; s++) {
                    var source = scripts[s].text || '';
                    var match = source.match(/scheduler_processor\.php\?[^"'\\\s<]+/);
                    if (match) { found = match[0]; break; }
                  }
                  var events = [];
                  if (window.scheduler && scheduler.getEvents) {
                    var list = scheduler.getEvents();
                    for (var j = 0; j < list.length; j++) {
                      var ev = list[j];
                      events.push({id:String(ev.id || ''), start:fmt(ev.start_date), end:fmt(ev.end_date), text:String(ev.text || ''), room:String(ev.zimmerkuerzel || ev.room || ''), teacher:String(ev.lehrerkuerzelname || '')});
                    }
                  }
                  note = JSON.stringify({url: found, events: events});
                } catch (ignore) { note = ''; }
                window.FanotesHtml.note('GEN', note);
                var size = 80000;
                var n = Math.max(1, Math.ceil(html.length / size));
                window.FanotesHtml.begin('GEN');
                for (var i = 0; i < n; i++) window.FanotesHtml.chunk('GEN', html.substring(i * size, (i + 1) * size));
                window.FanotesHtml.endHtml('GEN');
              } catch (e) {
                window.FanotesHtml.fail('GEN', String(e && e.message || e));
              }
            })()
        """

        fun localAddressFamily(): String = runCatching {
            var v4 = false
            var v6 = false
            val interfaces = NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
            for (iface in interfaces) {
                if (!iface.isUp || iface.isLoopback) continue
                for (address in iface.inetAddresses) {
                    if (address.isLoopbackAddress || address.isLinkLocalAddress) continue
                    if (address is Inet4Address) v4 = true
                    if (address is Inet6Address) v6 = true
                }
            }
            when {
                v4 && v6 -> "dual"
                v6 -> "ipv6"
                v4 -> "ipv4"
                else -> "unknown"
            }
        }.getOrDefault("unknown")

        internal fun navigationAllowed(target: String, tam: Boolean = false, identityHosts: Set<String> = emptySet()): Boolean {
            if (webReadAllowed(target)) return true
            val host = runCatching { URI(target).host }.getOrNull()?.lowercase().orEmpty()
            if (isMicrosoftLoginHost(host)) return true
            // Only a TAM connection's browser reads intranet pages (actions and logout stay blocked) and passes its stored identity hosts.
            if (!tam || !target.startsWith("https://")) return false
            if (host == ch.fasrv.fanotes.schulnetz.TAM_HOST) return !ch.fasrv.fanotes.schulnetz.tamActionBlocked(target)
            return tamIdentityHostAllowed(host, identityHosts)
        }
    }
}
