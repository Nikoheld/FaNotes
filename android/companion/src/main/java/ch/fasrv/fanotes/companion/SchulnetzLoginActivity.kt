@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
package ch.fasrv.fanotes.companion

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.schulnetz.*

/** What the sign-in page needs from the app. Tests give their own. */
internal interface LoginHost {
    fun log(line: String)
    fun consumeOauthPermit(): Boolean
    /** The page cannot run here at all (no WebView profiles): the waiting sign-in ends as cancelled. */
    fun refuse(tam: Boolean)
    fun deskPrefs(): DeskPrefs
    /** TAM: the user name of the password the connection keeps; the same user's new password replaces it without asking. */
    fun tamSavedUser(): String? = null
}

private class GraphLoginHost(private val graph: CompanionGraph) : LoginHost {
    override fun log(line: String) = graph.schulnetzLog.info(line)
    override fun consumeOauthPermit() = graph.consumeOauthPermit()
    override fun refuse(tam: Boolean) { if (tam) graph.finishTamLogin(false) else graph.finishVisibleLogin(null) }
    override fun deskPrefs() = graph.deskPrefs()
    override fun tamSavedUser() = graph.tamSavedUserForLogin()
}

/** Why the sign-in page shows a card instead of leaving the person in front of a dead page. */
internal sealed interface LoginProblem {
    /** A navigation the sign-in does not open here. [openUrl] is null for Schulnetz pages (read-only rules). */
    data class Blocked(val host: String, val openUrl: String?) : LoginProblem
    /** The page shows nothing readable some seconds after it started. */
    data class Blank(val openUrl: String?) : LoginProblem
    data class LoadFailed(val openUrl: String?) : LoginProblem
    /** A sign-in app (Microsoft Authenticator) was asked for but is not installed. */
    data class AppMissing(val openUrl: String?) : LoginProblem
    data object Crashed : LoginProblem
}

internal class LoginUi {
    var loading by mutableStateOf(true)
    var problem by mutableStateOf<LoginProblem?>(null)
    /** The page has text, but it may still look white (a drawing problem): the bar offers "Seite bleibt leer?". */
    var offerBlankHelp by mutableStateOf(false)
    /** TAM: signed in with the password form; the user is asked whether Kanti+ may keep the password. */
    var askSavePassword by mutableStateOf(false)
}

/**
 * The school site owns the page. Kanti+ only draws the bar around it.
 *
 * The WebView is a plain view below a Compose bar (no AndroidView inside a Scaffold), every main-frame
 * step is logged by host and path, and a blocked step, a failed load or a page that stays blank shows a
 * card with "Im Browser öffnen" / "Erneut versuchen" instead of a white page.
 */
class SchulnetzLoginActivity : ComponentActivity() {
    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AppLanguage.wrap(newBase))
    }

    internal var webView: WebView? = null
        private set
    internal val ui = LoginUi()
    private lateinit var host: LoginHost
    private val handler = Handler(Looper.getMainLooper())
    /** Federated identity-provider hosts this sign-in reached from a Microsoft page. */
    private val federated = mutableSetOf<String>()
    /** Main-frame targets allowed since the last Schulnetz page: a redirect chain may pass Microsoft before the page commits. */
    private val navChain = mutableListOf<String>()
    private var serial = 0
    private var compat = false
    private var startUrl = ""
    private var base = ""
    private var tam = false
    /** How a TAM sign-in went (Microsoft, central login or the password form), for the silent sign-in later. */
    private val tamTracker = TamLoginTracker()
    private var viewOnly = false
    private var slot = ""
    private var openedAt = 0L
    private var pages = 0
    private var signedIn = false
    private var sizeLines = 0
    private var lastSize = ""
    private var pageStartedAt = 0L
    private var webFrame: LinearLayout? = null
    /** TAM: what the user typed into the school's password form (main thread only, never logged). */
    private var typedCredential: Pair<String, String>? = null
    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() { webView?.takeIf { it.canGoBack() }?.goBack() }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        base = intent.getStringExtra(EXTRA_BASE).orEmpty()
        val schoolHost = intent.getStringExtra(EXTRA_HOST).orEmpty()
        // A password an earlier sign-in handed over and nobody took is dropped now.
        SchulnetzLoginBridge.takeTamCredential()
        if (base.isBlank() || schoolHost.isBlank()) { finish(); return }
        host = hostOverride?.invoke(this) ?: GraphLoginHost((application as CompanionApplication).graph)
        viewOnly = intent.getBooleanExtra(EXTRA_VIEW, false)
        // The connection's own cookie jar; TAM intranet pages instead of Schulnetz ones.
        slot = intent.getStringExtra(EXTRA_SLOT).orEmpty()
        tam = SchoolProvider.of(intent.getStringExtra(EXTRA_PROVIDER)) == SchoolProvider.TAM
        if (!SchoolCookies.isolated(slot)) {
            host.log("visible login activity refused reason=no-webview-profiles")
            host.refuse(tam)
            finish(); return
        }
        val explicit = intent.getStringExtra(EXTRA_URL).orEmpty()
        if (!viewOnly && savedInstanceState?.getBoolean(STATE_PERMITTED) != true && !host.consumeOauthPermit()) {
            host.log("visible login activity refused reason=oauth-not-permitted")
            finish(); return
        }
        compat = savedInstanceState?.getBoolean(STATE_COMPAT) ?: loginPrefs().getBoolean(PREF_COMPAT, false)
        startUrl = if (viewOnly && explicit.isNotBlank()) explicit else if (tam) base else webLoginUrl(base)
        openedAt = SystemClock.elapsedRealtime()
        onBackPressedDispatcher.addCallback(this, back)

        val prefs = host.deskPrefs()
        val reduced = systemReducesMotion(contentResolver)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        }
        // Edge to edge: the root keeps its content out of the bars, the cutout and the keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsetsCompat.CONSUMED
        }
        val bar = ComposeView(this).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            setContent {
                CompanionTheme(themeId = prefs.theme, systemDark = isSystemInDarkTheme(), accent = prefs.accent, amoled = prefs.amoled, reducedMotion = reduced) {
                    val background = MaterialTheme.colorScheme.background
                    val dark = background.luminance() < 0.5f
                    SideEffect {
                        root.setBackgroundColor(background.toArgb())
                        WindowCompat.getInsetsController(window, window.decorView).apply {
                            isAppearanceLightStatusBars = !dark
                            isAppearanceLightNavigationBars = !dark
                        }
                    }
                    LoginBar(
                        title = if (viewOnly) t(R.string.school_session) else if (tam) t(R.string.connect_tam) else t(R.string.connect_schulnetz),
                        loading = ui.loading,
                        problem = ui.problem,
                        onClose = { finish() },
                        onRetry = ::retry,
                        onOpenBrowser = ::openInBrowser,
                        offerBlankHelp = ui.offerBlankHelp && ui.problem == null,
                        onBlankHelp = ::blankHelp,
                    )
                    if (ui.askSavePassword) SavePasswordDialog(onSave = { finishTamSignIn(save = true) }, onSkip = { finishTamSignIn(save = false) })
                }
            }
        }
        root.addView(bar)
        val frame = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
        }
        webFrame = frame
        root.addView(frame)
        setContentView(root)
        val web = createWebView()
        frame.addView(web, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        host.log(
            "login open provider=${if (tam) "tam" else "schulnetz"} view=$viewOnly slot=${if (slot.isBlank()) "primary" else "other"} " +
                "profile=${slotWebProfile(slot) != null} mode=${if (compat) "compat" else "normal"} sdk=${Build.VERSION.SDK_INT} " +
                "webview=${webViewVersion()} ua=${uaLabel(web)} hw=${web.isHardwareAccelerated} start=${loginLogPath(startUrl)}",
        )
        web.loadUrl(startUrl)
    }

    private fun loginPrefs() = getSharedPreferences(LOGIN_PREFS, MODE_PRIVATE)

    private fun webViewVersion(): String = runCatching {
        val info = WebViewCompat.getCurrentWebViewPackage(this)
        if (info == null) "-" else "${info.packageName.substringAfterLast('.')}:${info.versionName}"
    }.getOrDefault("-")

    private fun uaLabel(web: WebView): String {
        val ua = web.settings.userAgentString.orEmpty()
        val major = Regex("""Chrome/(\d+)""").find(ua)?.groupValues?.get(1) ?: "-"
        return (if (compat) "modern:" else "shared:") + major
    }

    private fun createWebView(): WebView {
        val web = WebView(this)
        webView = web
        SchoolCookies.bind(web, slot)
        prepareWebView(web, slot)
        applyMode(web)
        web.webViewClient = LoginClient()
        // TAM only: the password form hands what the user typed to Kanti+, which asks before keeping it. The listener
        // exists only in frames of https://intranet.tam.ch, and only the main frame's messages count.
        if (tam && !viewOnly && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            runCatching {
                WebViewCompat.addWebMessageListener(web, TAM_CAPTURE_BRIDGE, setOf(TAM_ORIGIN)) { view, message, origin, mainFrame, _ ->
                    if (view !== webView || isDestroyed || signedIn) return@addWebMessageListener
                    val typed = tamCaptureMessage(message.data) ?: return@addWebMessageListener
                    if (tamCaptureAccepted(view.url, typed.first, typed.second, mainFrame, origin.toString().trimEnd('/'))) typedCredential = typed
                }
            }.onFailure { host.log("login password capture unavailable error=${it.javaClass.simpleName}") }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                // Errors only, without the page's text: shape, source host and path, line.
                if (message.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    host.log("login console error source=${consoleSourceForLog(message.sourceId())} line=${message.lineNumber()} msg=${sanitizeConsoleMessage(message.message().orEmpty())}")
                }
                return true
            }
        }
        web.addOnLayoutChangeListener { view, left, top, right, bottom, _, _, _, _ ->
            val size = "${right - left}x${bottom - top}"
            if (size != lastSize && sizeLines < 8) {
                lastSize = size
                sizeLines++
                val rootView = view.rootView
                host.log("login size webview=$size window=${rootView.width}x${rootView.height} shown=${view.isShown} attached=${view.isAttachedToWindow}")
            }
        }
        return web
    }

    /**
     * Normal: the shared settings, the same agent as the headless reader and the server (a Schulnetz session
     * made here is read there). Compat, after a page stayed blank: a current Chrome agent with the WebView's
     * own major version, drawn in software.
     */
    private fun applyMode(web: WebView) {
        if (compat) {
            val real = runCatching { WebSettings.getDefaultUserAgent(this) }.getOrDefault("")
            web.settings.userAgentString = modernLoginUserAgent(real)
            web.setLayerType(View.LAYER_TYPE_SOFTWARE, null)
        } else {
            web.settings.userAgentString = SCHULNETZ_USER_AGENT
            web.setLayerType(View.LAYER_TYPE_NONE, null)
        }
    }

    private inner class LoginClient : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val target = request.url?.toString().orEmpty()
            val main = request.isForMainFrame
            val decision = if (tam) tamLoginNavigationDecision(target) else loginNavigationDecision(target, base, view.url, federated, main, navChain.toList())
            if (main || !decision.allowed) {
                host.log("login nav frame=${if (main) "main" else "sub"} host=${decision.host} path=${decision.path} allowed=${decision.allowed} kind=${decision.kind.name.lowercase()} reason=${decision.reason} redirect=${request.isRedirect} gesture=${request.hasGesture()}")
            }
            decision.admitsHost?.let { admitted ->
                federated += admitted
                host.log("login federated host admitted host=$admitted")
            }
            if (decision.kind == LoginNavKind.APP_LINK) {
                handOffToApp(target)
                return true
            }
            if (decision.allowed) {
                if (main) {
                    if (tam) tamTracker.visit(target)
                    if (decision.kind == LoginNavKind.SCHOOL) navChain.clear()
                    navChain += target
                    if (navChain.size > 12) navChain.removeAt(0)
                }
                return false
            }
            // A frame inside the page (SSO probes, widgets) is only dropped; a whole page gets a card.
            if (main) showProblem(LoginProblem.Blocked(decision.host, target.takeIf { browserOpenable(it) && decision.reason != "schulnetz-read-only" }))
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val target = request.url?.toString().orEmpty()
            if (!(if (tam) tamActionBlocked(target) else schulnetzActionBlocked(target))) return null
            val main = request.isForMainFrame
            val targetHost = runCatching { request.url?.host }.getOrNull()?.lowercase().orEmpty()
            host.log("login request blocked frame=${if (main) "main" else "sub"} host=${targetHost.ifBlank { "-" }} path=${loginLogPath(target)} rule=read-only")
            // The empty answer would be a white page: the person gets the card instead.
            if (main) handler.post { showProblem(LoginProblem.Blocked(targetHost.ifBlank { "-" }, null)) }
            return WebResourceResponse("text/plain", "utf-8", java.io.ByteArrayInputStream(ByteArray(0)))
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            if (webView !== view) return
            pages++
            if (tam && url != null) tamTracker.visit(url)
            pageStartedAt = SystemClock.elapsedRealtime()
            ui.loading = true
            if (ui.problem !is LoginProblem.Crashed) ui.problem = null
            ui.offerBlankHelp = false
            back.isEnabled = view.canGoBack()
            host.log("login page started host=${hostOf(url)} path=${loginLogPath(url.orEmpty())}")
            val mine = ++serial
            handler.removeCallbacksAndMessages(WATCHDOG)
            handler.postAtTime({ checkBlank(view, mine) }, WATCHDOG, SystemClock.uptimeMillis() + BLANK_AFTER_MS)
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) { back.isEnabled = view.canGoBack() }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
            if (!request.isForMainFrame) return
            val url = request.url?.toString().orEmpty()
            host.log("login http host=${hostOf(url)} path=${loginLogPath(url)} status=${errorResponse.statusCode}")
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            val url = request.url?.toString().orEmpty()
            host.log("login error host=${hostOf(url)} path=${loginLogPath(url)} code=${error.errorCode}")
            ui.loading = false
            showProblem(LoginProblem.LoadFailed(url.takeIf { browserOpenable(it) }))
        }

        override fun onPageCommitVisible(view: WebView, url: String?) {
            if (webView === view) injectTamCapture(view, url)
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (webView !== view || isDestroyed || isFinishing) return
            injectTamCapture(view, url)
            ui.loading = false
            back.isEnabled = view.canGoBack()
            host.log("login page finished host=${hostOf(url)} path=${loginLogPath(url)} ms=${SystemClock.elapsedRealtime() - pageStartedAt}")
            val mine = serial
            handler.postDelayed({ probe(view, mine, "finish") { result -> onFinishProbe(view, mine, result) } }, PROBE_AFTER_FINISH_MS)
            view.evaluateJavascript(HTML_JS) { raw ->
                val html = decodeJsString(raw)
                val done = if (tam) tamSignedIn(url, html, base) else isLoggedInLanding(url, html)
                if (webView === view && !isFinishing && !isDestroyed && !viewOnly && !signedIn && done) {
                    signedIn = true
                    host.log("login landing reached mode=${if (compat) "compat" else "normal"} pages=$pages")
                    // A sign-in that only worked in compatibility mode starts there next time.
                    if (compat) loginPrefs().edit().putBoolean(PREF_COMPAT, true).apply()
                    SchulnetzLoginBridge.landingUrl = url
                    SchulnetzLoginBridge.landingHtml = html
                    SchulnetzLoginBridge.provider = if (tam) SchoolProvider.TAM.wire else SchoolProvider.SCHULNETZ.wire
                    if (tam) {
                        tamTracker.visit(url)
                        SchulnetzLoginBridge.loginMethod = tamTracker.method
                        SchulnetzLoginBridge.loginHosts = tamTracker.hosts
                        host.log("login method=${tamTracker.method} hosts=${tamTracker.hosts.size} typed=${typedCredential != null}")
                        runCatching { SchoolCookies.manager(slot).flush() }
                        if (tamTracker.method == TAM_METHOD_FORM && typedCredential != null) {
                            // A kept password is replaced by the new one; otherwise the user decides.
                            if (host.tamSavedUser() == typedCredential?.first) finishTamSignIn(save = true) else ui.askSavePassword = true
                            return@evaluateJavascript
                        }
                        typedCredential = null
                    }
                    runCatching { SchoolCookies.manager(slot).flush() }
                    setResult(RESULT_OK); finish()
                }
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            host.log("login render process gone crashed=${detail.didCrash()} priority=${detail.rendererPriorityAtExit()}")
            if (webView === view) {
                webView = null
                (view.parent as? ViewGroup)?.removeView(view)
                ui.loading = false
                showProblem(LoginProblem.Crashed)
            }
            view.destroy()
            return true
        }
    }

    /** Ten seconds after a page started: if it still shows nothing readable, say so. */
    private fun checkBlank(view: WebView, mine: Int) {
        if (webView !== view || mine != serial || isFinishing || isDestroyed) return
        probe(view, mine, "watchdog") { result ->
            if (webView !== view || mine != serial || isFinishing || isDestroyed) return@probe
            if (result == null || result.blank) showProblem(LoginProblem.Blank((view.url ?: startUrl).takeIf { browserOpenable(it) }))
            else ui.offerBlankHelp = true
        }
    }

    /**
     * A page that finished loading and shows readable text is not blank: a "page stays blank" card the
     * watchdog raised on a slow network goes away (never a blocked, crashed or other card) and a
     * pending watchdog of this navigation is dropped. A stale navigation (older [mine]) does nothing.
     */
    private fun onFinishProbe(view: WebView, mine: Int, result: LoginContentProbe?) {
        if (webView !== view || mine != serial || isFinishing || isDestroyed) return
        if (result == null || result.blank) return
        handler.removeCallbacksAndMessages(WATCHDOG)
        if (ui.problem is LoginProblem.Blank) {
            ui.problem = null
            host.log("login problem cleared kind=blank reason=page-has-text")
        }
        ui.offerBlankHelp = true
    }

    private fun probe(view: WebView, mine: Int, at: String, then: (LoginContentProbe?) -> Unit) {
        if (webView !== view || mine != serial || isDestroyed) return
        val url = view.url.orEmpty()
        var answered = false
        // A hung renderer never answers: the watchdog then treats the page as blank.
        val fallback = Runnable {
            if (answered) return@Runnable
            answered = true
            host.log("login probe at=$at host=${hostOf(url)} path=${loginLogPath(url)} answer=none")
            then(null)
        }
        handler.postDelayed(fallback, PROBE_ANSWER_MS)
        view.evaluateJavascript(LOGIN_CONTENT_PROBE_JS) { raw ->
            if (answered) return@evaluateJavascript
            answered = true
            handler.removeCallbacks(fallback)
            val result = parseLoginContentProbe(raw)
            host.log("login probe at=$at host=${hostOf(url)} path=${loginLogPath(url)} ${result?.forLog() ?: "answer=unreadable"} viewSize=${view.width}x${view.height}")
            then(result)
        }
    }

    private fun showProblem(problem: LoginProblem) {
        if (isFinishing || isDestroyed) return
        if (ui.problem == problem) return
        ui.problem = problem
        ui.loading = false
        host.log("login problem shown kind=${problemKind(problem)}")
    }

    private fun handOffToApp(target: String) {
        val scheme = target.substringBefore(':').lowercase()
        val intent = runCatching {
            if (scheme == "intent") Intent.parseUri(target, Intent.URI_INTENT_SCHEME) else Intent(Intent.ACTION_VIEW, Uri.parse(target))
        }.getOrNull()
        if (intent == null) {
            host.log("login app hand-off failed scheme=$scheme reason=unparsable")
            showProblem(LoginProblem.AppMissing(webView?.url?.takeIf { browserOpenable(it) }))
            return
        }
        safeLoginHandOff(intent)
        val fallback = intent.getStringExtra("browser_fallback_url")
        try {
            startActivity(intent)
            host.log("login app hand-off scheme=$scheme package=${intent.`package`?.take(60) ?: "-"}")
        } catch (_: ActivityNotFoundException) {
            host.log("login app hand-off missing scheme=$scheme package=${intent.`package`?.take(60) ?: "-"} fallback=${fallback != null}")
            val view = webView
            if (fallback != null && view != null && loginNavigationDecision(fallback, base, view.url, federated, true, navChain.toList()).let { it.allowed && it.kind != LoginNavKind.APP_LINK }) {
                view.loadUrl(fallback)
            } else {
                showProblem(LoginProblem.AppMissing(view?.url?.takeIf { browserOpenable(it) }))
            }
        } catch (error: SecurityException) {
            host.log("login app hand-off refused scheme=$scheme error=${error.javaClass.simpleName}")
            showProblem(LoginProblem.AppMissing(webView?.url?.takeIf { browserOpenable(it) }))
        }
    }

    /** Adds the password-form listener to a TAM page (only on https intranet.tam.ch; the script runs once per page). */
    private fun injectTamCapture(view: WebView, url: String?) {
        if (!tam || viewOnly || signedIn) return
        val uri = runCatching { java.net.URI(url.orEmpty()) }.getOrNull() ?: return
        if (!uri.scheme.equals("https", true) || !uri.host.equals(TAM_HOST, true)) return
        view.evaluateJavascript(TAM_CAPTURE_JS, null)
    }

    /** The TAM sign-in is done: hands the typed password over (kept only with [save]) and closes the page. */
    internal fun finishTamSignIn(save: Boolean) {
        ui.askSavePassword = false
        val typed = typedCredential
        typedCredential = null
        // Without "save" the password itself stays here; only the choice goes on.
        if (typed != null) SchulnetzLoginBridge.handOver(TamCredential(typed.first, if (save) typed.second else "", save))
        host.log("login password choice save=$save")
        setResult(RESULT_OK)
        finish()
    }

    internal fun retry() {
        val problem = ui.problem
        host.log("login action retry kind=${problem?.let(::problemKind) ?: "-"} mode=${if (compat || problem is LoginProblem.Blank) "compat" else "normal"}")
        ui.problem = null
        if (problem is LoginProblem.Crashed || webView == null) {
            recreate()
            return
        }
        val view = webView ?: return
        // A blank page is tried again in compatibility mode: a current agent, software drawing.
        if (problem is LoginProblem.Blank && !compat) {
            compat = true
            applyMode(view)
        }
        ui.loading = true
        navChain.clear()
        view.stopLoading()
        view.loadUrl(startUrl)
    }

    /** The person says the page looks empty although it has content (for example a drawing problem). */
    internal fun blankHelp() {
        val view = webView
        host.log("login action blank-help host=${hostOf(view?.url)} path=${loginLogPath(view?.url.orEmpty())}")
        showProblem(LoginProblem.Blank((view?.url ?: startUrl).takeIf { browserOpenable(it) }))
    }

    internal fun openInBrowser() {
        val url = when (val problem = ui.problem) {
            is LoginProblem.Blocked -> problem.openUrl
            is LoginProblem.Blank -> problem.openUrl
            is LoginProblem.LoadFailed -> problem.openUrl
            is LoginProblem.AppMissing -> problem.openUrl
            else -> null
        } ?: return
        host.log("login action open-browser host=${hostOf(url)} path=${loginLogPath(url)}")
        runCatching {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))
        }.onFailure { host.log("login action open-browser failed error=${it.javaClass.simpleName}") }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean(STATE_PERMITTED, true)
        outState.putBoolean(STATE_COMPAT, compat)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        if (::host.isInitialized && openedAt > 0 && !signedIn && isFinishing) {
            host.log("login closed signedIn=false seconds=${(SystemClock.elapsedRealtime() - openedAt) / 1000} pages=$pages problem=${ui.problem?.let(::problemKind) ?: "-"}")
        }
        handler.removeCallbacksAndMessages(null)
        val view = webView
        webView = null
        view?.stopLoading()
        view?.destroy()
        super.onDestroy()
    }

    companion object {
        private const val STATE_PERMITTED = "login-permitted"
        private const val STATE_COMPAT = "login-compat"
        private const val LOGIN_PREFS = "schulnetz-login"
        private const val PREF_COMPAT = "compat-mode"
        private val WATCHDOG = Any()
        internal const val BLANK_AFTER_MS = 10_000L
        private const val PROBE_AFTER_FINISH_MS = 2_500L
        private const val PROBE_ANSWER_MS = 3_000L
        const val EXTRA_BASE = "base"; const val EXTRA_HOST = "host"; const val EXTRA_URL = "url"; const val EXTRA_VIEW = "view"
        const val EXTRA_SLOT = "slot"; const val EXTRA_PROVIDER = "provider"
        private const val HTML_JS = "(function(){return document.documentElement?document.documentElement.outerHTML:''})()"
        /** Tests only: the app side of the sign-in page. */
        @Volatile internal var hostOverride: ((ComponentActivity) -> LoginHost)? = null
    }
}

private fun hostOf(url: String?): String {
    val value = runCatching { java.net.URI(url ?: return "-").host }.getOrNull()?.lowercase().orEmpty()
    return when {
        value.isBlank() -> "-"
        isIpLiteral(value) -> "ip"
        else -> value.take(80)
    }
}

private fun browserOpenable(url: String?): Boolean =
    url != null && runCatching { java.net.URI(url).scheme.equals("https", true) && !java.net.URI(url).host.isNullOrBlank() }.getOrDefault(false)

private fun problemKind(problem: LoginProblem): String = when (problem) {
    is LoginProblem.Blocked -> "blocked"
    is LoginProblem.Blank -> "blank"
    is LoginProblem.LoadFailed -> "load-failed"
    is LoginProblem.AppMissing -> "app-missing"
    LoginProblem.Crashed -> "crashed"
}

@Composable
private fun LoginBar(
    title: String,
    loading: Boolean,
    problem: LoginProblem?,
    onClose: () -> Unit,
    onRetry: () -> Unit,
    onOpenBrowser: () -> Unit,
    offerBlankHelp: Boolean,
    onBlankHelp: () -> Unit,
) {
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            ActionIcon(Icons.Outlined.Close, t(R.string.close_school_sign_in)) { onClose() }
            Column(Modifier.weight(1f).padding(start = 4.dp)) {
                Text(title, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (offerBlankHelp) TextButton(onClick = onBlankHelp) {
                Text(t(R.string.login_blank_title), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, maxLines = 1)
            }
        }
        if (loading) LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp), trackColor = LocalCompanionSemantics.current.sunken)
        else HorizontalDivider(color = LocalCompanionSemantics.current.hairline)
        if (problem != null) {
            Box(Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag("login-problem")) {
                LoginProblemCard(problem, onRetry, onOpenBrowser)
            }
        }
    }
}

@Composable
private fun LoginProblemCard(problem: LoginProblem, onRetry: () -> Unit, onOpenBrowser: () -> Unit) {
    val (title, body, openUrl) = when (problem) {
        is LoginProblem.Blocked -> Triple(t(R.string.login_blocked_title), t(R.string.login_blocked_body, problem.host), problem.openUrl)
        is LoginProblem.Blank -> Triple(t(R.string.login_blank_title), t(R.string.login_blank_body), problem.openUrl)
        is LoginProblem.LoadFailed -> Triple(t(R.string.could_not_open_schulnetz), t(R.string.school_page_failed), problem.openUrl)
        is LoginProblem.AppMissing -> Triple(t(R.string.login_app_missing_title), t(R.string.login_app_missing_body), problem.openUrl)
        LoginProblem.Crashed -> Triple(t(R.string.login_crashed_title), t(R.string.login_crashed_body), null)
    }
    val (container, _) = toneColors(StateTone.Warning)
    Surface(color = container, shape = MaterialTheme.shapes.medium, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 12.dp, top = 14.dp, bottom = 4.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface)
            Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 2.dp))
            if (openUrl != null) Text(t(R.string.login_browser_note), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = onRetry, contentPadding = PaddingValues(horizontal = 0.dp, vertical = 8.dp)) {
                    Text(t(R.string.try_again), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                }
                if (openUrl != null) TextButton(onClick = onOpenBrowser, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp)) {
                    Text(t(R.string.open_in_browser), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                }
            }
        }
    }
}

@Composable
private fun SavePasswordDialog(onSave: () -> Unit, onSkip: () -> Unit) {
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onSkip,
        title = { Text(t(R.string.tam_password_save_title)) },
        text = { Text(t(R.string.tam_password_save_body)) },
        confirmButton = { TextButton(onClick = onSave) { Text(t(R.string.tam_password_save)) } },
        dismissButton = { TextButton(onClick = onSkip) { Text(t(R.string.tam_password_not_now)) } },
    )
}

object SchulnetzLoginBridge {
    var landingUrl = ""; var landingHtml = ""; var provider = ""
    /** TAM only: "azure", "oidc" or "form", and the hosts an "oidc" sign-in passed. */
    var loginMethod = ""; var loginHosts: List<String> = emptyList()
    /** TAM only: the password the user typed into the school's form, and whether to keep it. Taken once. */
    @Volatile private var tamCredential: TamCredential? = null
    private val clearer = Handler(Looper.getMainLooper())

    /** Hands [credential] to the app; it is dropped after [TAM_CREDENTIAL_KEEP_MS] if nobody takes it. */
    fun handOver(credential: TamCredential) {
        tamCredential = credential
        clearer.removeCallbacksAndMessages(null)
        clearer.postDelayed({ if (tamCredential === credential) tamCredential = null }, TAM_CREDENTIAL_KEEP_MS)
    }

    /** Takes the handed-over credential (once). */
    fun takeTamCredential(): TamCredential? {
        val taken = tamCredential
        tamCredential = null
        return taken
    }

    const val TAM_CREDENTIAL_KEEP_MS = 60_000L
}
internal fun prepareWebView(web: WebView, slot: String = ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT) {
    val cookies = SchoolCookies.manager(slot)
    cookies.setAcceptCookie(true)
    cookies.setAcceptThirdPartyCookies(web, true)
    web.settings.javaScriptEnabled = true
    web.settings.domStorageEnabled = true
    web.settings.allowFileAccess = false
    web.settings.allowContentAccess = false
    web.settings.userAgentString = SCHULNETZ_USER_AGENT
}
internal fun decodeJsString(raw: String?): String {
    if (raw.isNullOrBlank() || raw == "null") return ""
    val parsed = runCatching { parseJson(raw) }.getOrNull()
    return (parsed as? JsonValue.Str)?.value ?: raw.trim().trim('"')
}

/**
 * Narrows an app hand-off from a sign-in page (an intent:// or app link) the way browsers do: only an app that opens
 * browsable links, never one of ours by component or selector, and no URI permission grants a page could ask for.
 * The package stays: it limits the hand-off to the one app the sign-in names (such as an authenticator).
 */
internal fun safeLoginHandOff(intent: Intent): Intent = intent.apply {
    addCategory(Intent.CATEGORY_BROWSABLE)
    component = null
    selector = null
    flags = flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION).inv()
}
