package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.escapeJson
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.schulnetz.LIGHT_READ_LABELS
import ch.fasrv.fanotes.schulnetz.AKSA_SCHULNETZ_BASE
import ch.fasrv.fanotes.schulnetz.NotifySettings
import ch.fasrv.fanotes.schulnetz.RevealLedger
import ch.fasrv.fanotes.schulnetz.SchoolProvider
import ch.fasrv.fanotes.schulnetz.WebBrowserSession
import ch.fasrv.fanotes.schulnetz.ClassTimetableSummary
import ch.fasrv.fanotes.schulnetz.ClassWeek
import ch.fasrv.fanotes.schulnetz.RoomWeek
import ch.fasrv.fanotes.schulnetz.isClassCode
import ch.fasrv.fanotes.schulnetz.isRoomName
import ch.fasrv.fanotes.schulnetz.parseClassTimetableSummary
import ch.fasrv.fanotes.schulnetz.parseRoomOccupancy
import ch.fasrv.fanotes.schulnetz.parseClassWeek
import ch.fasrv.fanotes.schulnetz.parseRoomWeek
import ch.fasrv.fanotes.schulnetz.WebPairInfo
import ch.fasrv.fanotes.schulnetz.WebPairOffer
import ch.fasrv.fanotes.schulnetz.parseWebPairOffer
import ch.fasrv.fanotes.schulnetz.deviceLinkBody
import ch.fasrv.fanotes.schulnetz.displayPairCode
import ch.fasrv.fanotes.schulnetz.parseRevealLedger
import ch.fasrv.fanotes.schulnetz.parseWebPairInfo
import ch.fasrv.fanotes.schulnetz.parseWebSessions
import ch.fasrv.fanotes.schulnetz.revealsBody
import ch.fasrv.fanotes.schulnetz.webPairBody
import ch.fasrv.fanotes.schulnetz.notifySettingsFromStored
import ch.fasrv.fanotes.schulnetz.SCHULNETZ_API_PATH
import ch.fasrv.fanotes.schulnetz.SCHULNETZ_CLIENT_ID
import ch.fasrv.fanotes.schulnetz.SCHULNETZ_REFERER
import ch.fasrv.fanotes.schulnetz.SCHULNETZ_USER_AGENT
import ch.fasrv.fanotes.schulnetz.SchulnetzRaw
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.SchulnetzTokens
import ch.fasrv.fanotes.schulnetz.SessionProblem
import ch.fasrv.fanotes.schulnetz.WebSession
import ch.fasrv.fanotes.schulnetz.authorizationCodeForm
import ch.fasrv.fanotes.schulnetz.findIcalUrl
import ch.fasrv.fanotes.schulnetz.keepStoredRead
import ch.fasrv.fanotes.schulnetz.pageToken
import ch.fasrv.fanotes.schulnetz.tableCount
import ch.fasrv.fanotes.schulnetz.eventQueryWindow
import ch.fasrv.fanotes.schulnetz.examSchedulerUrl
import ch.fasrv.fanotes.schulnetz.findSchedulerUrl
import ch.fasrv.fanotes.schulnetz.icalBodyUsable
import ch.fasrv.fanotes.schulnetz.mergeById
import ch.fasrv.fanotes.schulnetz.mergeExamsById
import ch.fasrv.fanotes.schulnetz.mondaysBetween
import ch.fasrv.fanotes.schulnetz.overlayDated
import ch.fasrv.fanotes.schulnetz.overlayLessons
import ch.fasrv.fanotes.schulnetz.parseWeekSpan
import ch.fasrv.fanotes.schulnetz.confirmedLessonStamps
import ch.fasrv.fanotes.schulnetz.planWeekFetches
import ch.fasrv.fanotes.schulnetz.schedulerBodyUsable
import ch.fasrv.fanotes.schulnetz.schedulerWeekLoaded
import ch.fasrv.fanotes.schulnetz.spanOfEvents
import ch.fasrv.fanotes.schulnetz.weekMonday
import ch.fasrv.fanotes.schulnetz.classifySchulnetzPage
import ch.fasrv.fanotes.schulnetz.isForcedLogoutUrl
import ch.fasrv.fanotes.schulnetz.DiagnosticTrace
import ch.fasrv.fanotes.schulnetz.httpResultCategory
import ch.fasrv.fanotes.schulnetz.linkedPageUrl
import ch.fasrv.fanotes.schulnetz.pageUrl
import ch.fasrv.fanotes.schulnetz.redactSchulnetzSecrets
import ch.fasrv.fanotes.schulnetz.schedulerTransid
import ch.fasrv.fanotes.schulnetz.sessionIdsFromPage
import ch.fasrv.fanotes.schulnetz.startPageUrl
import ch.fasrv.fanotes.schulnetz.eventDay
import ch.fasrv.fanotes.schulnetz.isExamLike
import ch.fasrv.fanotes.schulnetz.isLesson
import ch.fasrv.fanotes.schulnetz.parseIcs
import ch.fasrv.fanotes.schulnetz.parseSchedulerNote
import ch.fasrv.fanotes.schulnetz.parseRenderedTimetable
import ch.fasrv.fanotes.schulnetz.parseStartAppointments
import ch.fasrv.fanotes.schulnetz.parseStartRecentGrades
import ch.fasrv.fanotes.schulnetz.parseTimetableHtml
import ch.fasrv.fanotes.schulnetz.parseKontoauszug
import ch.fasrv.fanotes.schulnetz.parseKontoSaldo
import ch.fasrv.fanotes.schulnetz.parseSchedulerXml
import ch.fasrv.fanotes.schulnetz.parseStartMessages
import ch.fasrv.fanotes.schulnetz.parseTokenJson
import ch.fasrv.fanotes.schulnetz.readAbsenceStatement
import ch.fasrv.fanotes.schulnetz.withAbsenceStatement
import ch.fasrv.fanotes.schulnetz.readExamsPage
import ch.fasrv.fanotes.schulnetz.dedupeExams
import ch.fasrv.fanotes.schulnetz.withOwnExams
import ch.fasrv.fanotes.schulnetz.readGradesPage
import ch.fasrv.fanotes.schulnetz.scanGradesPageAny
import ch.fasrv.fanotes.schulnetz.eventDate
import ch.fasrv.fanotes.schulnetz.refreshTokenForm
import ch.fasrv.fanotes.schulnetz.schedulerUrl
import ch.fasrv.fanotes.schulnetz.weekMondayKey
import ch.fasrv.fanotes.schulnetz.WeekSpan
import ch.fasrv.fanotes.schulnetz.schulnetzCallAllowed
import ch.fasrv.fanotes.schulnetz.sessionProblemText
import ch.fasrv.fanotes.schulnetz.toNormalizedJson
import ch.fasrv.fanotes.schulnetz.webReadAllowed
import ch.fasrv.fanotes.schulnetz.AGENDA_TOGGLE_CODES
import ch.fasrv.fanotes.schulnetz.AgendaToggleState
import ch.fasrv.fanotes.schulnetz.agendaPlanPage
import ch.fasrv.fanotes.schulnetz.agendaToggleAllowed
import ch.fasrv.fanotes.schulnetz.agendaToggleState
import ch.fasrv.fanotes.schulnetz.agendaToggleUrl
import ch.fasrv.fanotes.sync.SYNC_ORIGIN
import ch.fasrv.fanotes.sync.SyncSession
import android.os.Looper
import okhttp3.MediaType.Companion.toMediaType
import ch.fasrv.fanotes.net.httpsOnly
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.time.LocalDate
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/** Seconds the parse of a school-year answer (about 2 MB of XML) may take off the main thread; a week answer gets 8. */
internal const val RANGE_PARSE_SECONDS = 30L

/** A usable range answer, grouped by week. [year]: the whole school year (it also holds the appointments). */
internal class RangeLessons(
    val year: Boolean,
    val span: WeekSpan,
    val weeks: Map<java.time.LocalDate, List<ch.fasrv.fanotes.schulnetz.AgendaEvent>>,
    val emptyWeeks: Set<java.time.LocalDate>,
    val currentEmpty: Boolean,
    val termine: List<ch.fasrv.fanotes.schulnetz.AgendaEvent>?,
)

class SchulnetzHttpException(val status: Int, message: String) : Exception(message)

/** Server identity for Schulnetz. Guest identities have no email or password. */
data class SchoolAuth(
    val accountId: String,
    val token: String,
    val guest: Boolean = false,
)

fun SyncSession.asSchoolAuth() = SchoolAuth(accountId, token, guest = false)

/** Result of one authenticated delivery probe. The correlation joins the server clock to the device. */
data class ProbeAck(
    val serverAt: String,
    val correlation: String,
    val scenario: String,
    val count: Int,
    val probeRemaining: Int = -1,
    val clearRemaining: Int = -1,
)

/** Result of a device-scoped probe cleanup. [failed] means the file could not be updated. */
data class ProbeClear(val removed: Int, val failed: Boolean)

data class WebBundle(
    val snapshot: SchulnetzSnapshot,
    val problem: SessionProblem,
    val debugHtml: String,
    val session: WebSession,
    val okPages: Int = 0,
    val oauthPage: String? = null,
    val captures: Map<String, String> = emptyMap(),
    /** The page schulNetz refused in this read (loginto mode 1/6); it is left out of reads for a while. */
    val forbiddenPage: String? = null,
    /** Agenda types still switched on by a read; they are stored (agendaPending) and the next read switches them off. */
    val agendaUnrestored: Set<String> = emptySet(),
    /** The pages this read opened, also when a later one failed. */
    val pagesRead: Set<String> = emptySet(),
)

/** What a disconnect asks the server to keep of the grade history. */
enum class UnlinkHistory(internal val query: String) {
    /** Everything goes. */
    NONE(""),

    /** The changed and deleted grades of this school stay: only after a dialog that said so. */
    KEEP("keep"),

    /** This connection adds nothing; what the account already kept of earlier schools stays. */
    EARLIER("earlier"),
}

data class SchulnetzLinkState(
    val linked: Boolean = false,
    val baseUrl: String = AKSA_SCHULNETZ_BASE,
    val displayName: String = "",
    val needsReauth: Boolean = false,
    val lastPollAt: String = "",
    val lastError: String = "",
    val revision: Long = 0,
    val topic: String = "",
    val pushServer: String = "",
    val pushUrl: String = "",
    val settings: NotifySettings = NotifySettings(),
    val reachable: Boolean = true,
    /** "web" or "rest" for Schulnetz; "device" for a connection the phone reads and uploads (TAM). */
    val mode: String = "",
    /** Server time of the last alert-settings change, from the app or the browser. */
    val settingsUpdatedAt: String = "",
    /** Browsers (Kanti+ im Browser) that can read this connection. */
    val webSessions: Int = 0,
    /** When the server's web sign-in ends (ISO time); blank when unknown or not a web sign-in. */
    val signInExpiresAt: String = "",
    /** The server can keep a FaNotes account's changed and deleted grades after a disconnect. */
    val keepsGradeHistory: Boolean = false,
    /** The server orders a disconnect sent late by when the user made it, and leaves what was connected after. */
    val lateDisconnect: Boolean = false,
)

/** The answer of POST /refresh: the server read Schulnetz for this connection now (or its copy was fresh already). */
data class ServerRead(val ok: Boolean, val read: Boolean, val needsReauth: Boolean, val revision: Long, val lastError: String)

/** A request was started on the main thread (a bug: the caller must switch to Dispatchers.IO). */
class MainThreadNetworkException(request: String) : IllegalStateException("Network request on the main thread: $request")

class SchulnetzClient(
    private val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(40, TimeUnit.SECONDS)
        .writeTimeout(40, TimeUnit.SECONDS)
        .httpsOnly()
        .build(),
) {
    /** Timetable HTML and XML are parsed here so a large page cannot run on the UI thread. */
    private val timetableParse = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "schulnetz-parse").apply { isDaemon = true }
    }

    /** Requests a person waits for on screen (pairing a browser): a clear error after 15 s, never a hang. */
    private val interactiveHttp: OkHttpClient = http.newBuilder()
        .callTimeout(15, TimeUnit.SECONDS)
        .connectTimeout(8, TimeUnit.SECONDS)
        .build()

    /** The Mensa menu is read in the background, so it may take a little longer than a push callback allows. */
    private val mensaHttp: OkHttpClient = http.newBuilder()
        .callTimeout(20, TimeUnit.SECONDS)
        .connectTimeout(8, TimeUnit.SECONDS)
        .build()

    /** Bound used by the FCM callback so a push finishes inside a few seconds. */
    private val quickHttp: OkHttpClient = http.newBuilder()
        .callTimeout(6, TimeUnit.SECONDS)
        .connectTimeout(3, TimeUnit.SECONDS)
        .readTimeout(5, TimeUnit.SECONDS)
        .build()
    fun exchangeCode(baseUrl: String, code: String, verifier: String, deviceId: String): SchulnetzTokens =
        token(baseUrl, authorizationCodeForm(code, verifier, deviceId))

    fun refresh(baseUrl: String, refreshToken: String, deviceId: String): SchulnetzTokens =
        token(baseUrl, refreshTokenForm(refreshToken, deviceId))

    fun fetchRaw(baseUrl: String, accessToken: String, previous: SchulnetzSnapshot? = null): SchulnetzRaw {
        val root = baseUrl.trimEnd('/')
        val today = LocalDate.now()
        fun get(path: String): String? {
            val url = "$root$path"
            if (!schulnetzCallAllowed("GET", url)) return null
            val (status, body) = call("GET", url, schoolHeaders(accessToken, path.contains("index.php")), null)
            if (status == 401) throw SchulnetzHttpException(401, "Die Schulnetz-Sitzung ist abgelaufen.")
            return body.takeIf { status in 200..299 }
        }
        var spanStart = previous?.weekSpanStart.orEmpty()
        var spanEnd = previous?.weekSpanEnd.orEmpty()
        val planHtml = if ((spanStart.isBlank() || spanEnd.isBlank()) && previous?.weekFetched.isNullOrEmpty()) get("/index.php?pageid=22202") else null
        if (!planHtml.isNullOrBlank()) {
            parseWeekSpan(planHtml)?.let { span ->
                spanStart = span.start.toString()
                spanEnd = span.end.toString()
            }
        }
        val window = eventQueryWindow(spanStart, spanEnd, previous?.weekFetched.orEmpty(), previous?.icalFetchedAt.orEmpty(), today, java.time.Instant.now())
        val events = get("/rest/v1/me/events?min_date=${window.min}&max_date=${window.max}")
        return SchulnetzRaw(
            me = get("/rest/v1/me"),
            grades = get("/rest/v1/me/grades"),
            events = events,
            exams = get("/rest/v1/me/exams"),
            absences = get("/rest/v1/me/absences"),
            homework = get("/rest/v1/me/notes/homework"),
            messages = get("/rest/v1/me/notifications/push"),
            vacations = get("/rest/v1/me/vacations"),
            lateness = get("/rest/v1/me/lateness"),
            kontoHtml = get("/index.php?pageid=21411"),
            startHtml = get("/index.php?pageid=1"),
            eventMin = window.min.toString(),
            eventMax = window.max.toString(),
            weekSpanStart = spanStart,
            weekSpanEnd = spanEnd,
            eventsFetched = !events.isNullOrBlank(),
        )
    }

    /** The Mensa menu from the Kanti+ server (public, no sign-in). null when it cannot be read. Bounded at 20 s, not the push client's 6 s. */
    fun mensa(): String? {
        val (code, body) = call("GET", "$SYNC_ORIGIN$SCHULNETZ_API_PATH/mensa", mapOf("Accept" to "application/json"), null, mensaHttp)
        return body.takeIf { code in 200..299 }
    }

    /** [quick]: something the user waits for must not hang on it. */
    fun status(session: SchoolAuth, quick: Boolean = false): SchulnetzLinkState {
        val (code, body) = fanotes("GET", "/status", session, null, if (quick) quickHttp else http)
        if (code == 404) return SchulnetzLinkState(reachable = false)
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
        return parseStatus(body)
    }

    /**
     * Asks the server to read Schulnetz for this connection now. null when the server cannot (old server
     * 404, device link 409, rate limit 429, not polling 503, any other non-2xx) or answers garbage. May take
     * about 30 s; throws IOException on network trouble, so callers wrap it.
     */
    fun serverRead(session: SchoolAuth): ServerRead? {
        val (code, body) = fanotes("POST", "/refresh", session, "{}")
        if (code !in 200..299) return null
        val obj = runCatching { parseJson(body) }.getOrNull() as? JsonValue.Obj ?: return null
        val ok = obj.bool("ok") ?: return null
        return ServerRead(
            ok = ok,
            read = obj.bool("read") == true,
            needsReauth = obj.bool("needsReauth") == true,
            revision = obj.double("revision")?.toLong() ?: 0L,
            lastError = obj.string("lastError").orEmpty(),
        )
    }

    fun linkWeb(session: SchoolAuth, baseUrl: String, deviceId: String, userAgent: String, ssoCookies: Map<String, String>, displayName: String, hideGrades: Boolean, signInAge: Long? = null): SchulnetzLinkState {
        val cookies = ssoCookies.entries.joinToString(",") { (host, value) -> "${escapeJson(host)}:${escapeJson(value)}" }
        val payload = buildString {
            append("{\"mode\":\"web\",\"baseUrl\":").append(escapeJson(baseUrl))
            append(",\"deviceId\":").append(escapeJson(deviceId))
            append(",\"userAgent\":").append(escapeJson(userAgent))
            append(",\"displayName\":").append(escapeJson(displayName))
            append(",\"ssoCookies\":{").append(cookies).append('}')
            // This phone hides new marks: the server hides them from the first moment of the link.
            if (hideGrades) append(",\"guessGrades\":true")
            // How long ago the user signed in: a disconnect made since then wins over it (410).
            if (signInAge != null) append(",\"signInAge\":").append(signInAge)
            append('}')
        }
        val (code, body) = fanotes("PUT", "/link", session, payload)
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
        return parseStatus(body)
    }

    /** [school]: the address the read came from. The server refuses it (409) when the account is linked to another. */
    fun uploadSnapshot(session: SchoolAuth, snapshot: SchulnetzSnapshot, school: String) {
        // The grade history stays on the phone; the server keeps its own.
        val json = snapshot.toNormalizedJson(withHistory = false)
        // A semester of lessons is several hundred KB of JSON, too big for a plain upload; gzip keeps
        // it small. A server without gzip support answers 400/413/415, then the plain body is sent.
        var (code, body) = fanotes("PUT", "/snapshot", session, json, gzip = true, school = school)
        if (code == 400 || code == 413 || code == 415) {
            val plain = fanotes("PUT", "/snapshot", session, json, school = school)
            code = plain.first
            body = plain.second
        }
        if (code !in 200..299 && code != 404) throw SchulnetzHttpException(code, errorMessage(body, code))
    }

    /** Main-thread check; JVM tests replace it because they have no Android looper. */
    internal var onMainThread: () -> Boolean = { Looper.myLooper() == Looper.getMainLooper() }

    /**
     * Every request of this client runs off the main thread. Android would throw a bare
     * NetworkOnMainThreadException deep inside OkHttp; this says which call was made where, and a
     * unit test (with [onMainThread] wired to the test's main looper) catches a regression early.
     */
    private fun requireBackgroundThread(method: String, url: String) {
        if (!onMainThread()) return
        val path = runCatching { java.net.URI(url).path }.getOrNull().orEmpty()
        DiagnosticTrace.record("network", "main-thread", 0, "error", "$method $path")
        throw MainThreadNetworkException("$method $path")
    }

    fun fetchWeb(
        baseUrl: String,
        session: WebSession,
        loader: (String) -> LoadedPage,
        signedOut: Boolean = false,
        trace: (String) -> Unit = {},
        previous: SchulnetzSnapshot? = null,
        context: String = "",
        today: java.time.LocalDate = java.time.LocalDate.now(),
        fetchedNow: String = java.time.Instant.now().toString(),
        /** Pages schulNetz refused (loginto mode 1/6, logged by the school): left out of this read. */
        skipPages: Set<String> = emptySet(),
        /**
         * Sends one Agenda type toggle of page 22202 (SchulnetzBrowser.toggle). Null: hidden types are never switched
         * on, their data is kept. Only [agendaToggleAllowed] URLs reach it, never through [loader].
         */
        toggler: ((String) -> LoadedPage)? = null,
        /** Types an earlier read of this refresh switched on and could not switch off (its session was lost). */
        restoreAgenda: Set<String> = emptySet(),
        /**
         * Stores the Agenda types that are switched on or about to be, before each switch and after each one seen off.
         * True once it is on disk. Without it, or when it fails, nothing is switched on: a read killed half way would
         * leave the type on for good.
         */
        agendaPending: ((Set<String>) -> Boolean)? = null,
        /**
         * Loads the plain pages named in LIGHT_READ_LABELS by a same-origin fetch once this read has opened a usable page
         * (SchulnetzBrowser.loadLight; it falls back to one navigation by itself). Null: every page goes through [loader].
         */
        lightLoader: ((String) -> LoadedPage)? = null,
    ): WebBundle {
        val root = baseUrl.trimEnd('/')
        var id = session.id
        var transid = session.transid
        val errors = mutableListOf<String>()
        var debug = ""
        var sawSessionProblem = false
        var oauthPage: String? = null
        /** The page schulNetz refused in this read (mode 1/6). It is never asked for again in the same read. */
        var forbiddenPage: String? = null
        var okPages = 0
        var startUnloaded = false
        var planNote = ""
        var planError = ""
        val captured = linkedMapOf<String, String>()
        fun remember(name: String, page: LoadedPage) {
            if (name == "stundenplan") planNote = page.note
            if (page.body.isNotBlank()) {
                debug = page.body
                // A school-year timetable answer is about 2 MB: the diagnostic capture keeps its start only.
                captured[name] = if (page.body.length > 400_000) page.body.take(400_000) else page.body
                if (!page.body.trimStart().startsWith("<?xml")) trace("markup $name tables=${tableCount(page.body)}")
            }
            trace("page $name")
        }
        fun adopt(page: LoadedPage) {
            val found = sessionIdsFromPage(page.finalUrl, page.body) ?: return
            // Source only, never the values: page-scheduler and page-links are the fresh transid.
            trace("session ids source=${found.source}")
            id = found.id
            transid = found.transid
        }
        fun get(url: String, label: String, pageId: String): String {
            val started = System.nanoTime()
            val mainThread = onMainThread()
            val pageName = pageToken(url)
            fun duration() = (System.nanoTime() - started) / 1_000_000
            if (isForcedLogoutUrl(url) || !webReadAllowed(url)) {
                trace("blocked $label page=$pageName mainThread=$mainThread $context")
                errors += "Blockiert"
                if (label == "stundenplan") planError = "blocked"
                return ""
            }
            trace("request $label page=$pageName mainThread=$mainThread $context")
            // Never the first page of a read (okPages == 0): it may run the sign-in chain and opens the document.
            val load = if (lightLoader != null && okPages > 0 && label in LIGHT_READ_LABELS) lightLoader else loader
            val page = try {
                load(url)
            } catch (error: Exception) {
                trace("exception $label ${error.javaClass.simpleName} durationMs=${duration()} timeout=false cancelled=false mainThread=$mainThread $context")
                errors += "Laden fehlgeschlagen"
                if (label == "stundenplan") planError = error.javaClass.simpleName
                return ""
            }
            // A load that ended without a page (timeout, blocked, cancelled) is a failed load, not a
            // sign-in prompt, even when the Microsoft chain was on a Microsoft host at that moment.
            val classified = if (ch.fasrv.fanotes.schulnetz.unloadedPage(page.body, page.error)) {
                ch.fasrv.fanotes.schulnetz.PageClassification(SessionProblem.NONE, "unloaded")
            } else {
                classifySchulnetzPage(page.finalUrl.ifBlank { url }, page.body)
            }
            val timedOut = page.error == "timeout"
            val cancelled = page.error == "cancelled" || page.error == "render-process-gone" || page.error == "main-thread"
            trace("result $label status=${page.status} rule=${classified.rule} class=${classified.problem} bytes=${page.body.length} durationMs=${duration()} timeout=$timedOut cancelled=$cancelled mainThread=$mainThread final=${pageToken(page.finalUrl)} $context")
            if (label == "stundenplan") {
                planError = page.error.orEmpty()
                trace("stundenplan bytes=${page.body.length} tables=${tableCount(page.body)} timeout=$timedOut cancelled=$cancelled $context")
            }
            remember(label, page)
            if (classified.problem == SessionProblem.OAUTH_FAILED) {
                oauthPage = pageId
                errors += sessionProblemText(classified.problem)
                if (label == "stundenplan" && planError.isBlank()) planError = classified.problem.name
                return ""
            }
            if (classified.problem == SessionProblem.FORBIDDEN) {
                forbiddenPage = pageId
                trace("forbidden $label page=$pageName mode=${classified.mode.ifBlank { "-" }} $context")
            }
            if (classified.problem != SessionProblem.NONE) {
                sawSessionProblem = true
                errors += sessionProblemText(classified.problem)
                if (label == "stundenplan" && planError.isBlank()) planError = classified.problem.name
                return ""
            }
            if (page.error != null || page.status !in 200..299 || page.body.isBlank()) {
                errors += "Laden fehlgeschlagen"
                if (label == "start" && classified.rule == "unloaded") startUnloaded = true
                return ""
            }
            okPages += 1
            adopt(page)
            return page.body
        }
        val pages = linkedMapOf<String, String>()
        pages["1"] = if ("1" in skipPages && id.isNotBlank() && transid.isNotBlank()) "" else get(startPageUrl(root, id, transid, signedOut), "start", "1")
        // The timetable page comes last, right before its weeks: the scheduler only accepts the transid of the page
        // opened last. The Agenda (21200) was read only for its links, and the Terminliste (22108) is not read any more:
        // its paging is sticky (the last page opened, old rows with "Vergangene Termine anzeigen"), the appointments are
        // the 5_trm entries of the school-year timetable answer.
        val order = listOf(
            "21311" to "noten",
            "21111" to "absenzen",
            "21411" to "konto",
            "21312" to "pruefungen",
            "22202" to "stundenplan",
        ).filter { it.first !in skipPages }
        for ((pageId, label) in order) {
            // Without the start page the others would only run into the same unfinished load.
            if (sawSessionProblem || oauthPage != null || startUnloaded) break
            // A link on the page opened last, as a browser follows it; else the URL with the newest ids.
            val fromLink = pages.keys.reversed().firstNotNullOfOrNull { linkedPageUrl(pages[it].orEmpty(), pageId, root, id) }
            val url = fromLink ?: if (id.isBlank() || transid.isBlank()) "" else pageUrl(root, pageId, id, transid)
            if (url.isBlank()) {
                trace("stop $label, no session id to build a url")
                sawSessionProblem = true
                errors += sessionProblemText(SessionProblem.LOGIN_WALL)
                break
            }
            pages[pageId] = get(url, label, pageId)
        }
        // The start page contains recent marks, not a complete grade book.
        val grades = readGradesPage(pages["21311"].orEmpty())
        val absences = readAbsenceStatement(pages["21111"].orEmpty())
        val exams = readExamsPage(pages["21312"].orEmpty())
        // The `*` of a grade that is not released yet is read from the same page, only when its grades were read.
        val gradesScan = if (grades.error == null && !pages["21311"].isNullOrBlank()) scanGradesPageAny(pages["21311"].orEmpty()).takeIf { it.grades.isNotEmpty() } else null
        grades.error?.let { errors += it }
        absences.error?.let { errors += it }
        exams.error?.let { errors += it }
        val planHtml = pages["22202"].orEmpty()
        // The semester Schulnetz offers (createGridView from/to and the other markers); Prüfungsplan has the same range.
        val htmlSpan = parseWeekSpan(planHtml) ?: parseWeekSpan(pages["21312"].orEmpty())
        trace("semester span=${htmlSpan?.let { "${it.start}..${it.end}" } ?: "none"} $context")
        val icalUrl = findIcalUrl(planHtml, root)
        val icalAvailable = !icalUrl.isNullOrBlank() && webReadAllowed(icalUrl)
        // Without a range on the page, plan the school year from appointments and holidays,
        // not only the four weeks around today.
        val knownSpan = htmlSpan ?: previous.storedSpan()
        // Planning only: the fallback is not Schulnetz's range, so it is never stored as one.
        val planSpan = knownSpan ?: ch.fasrv.fanotes.schulnetz.fallbackSchoolSpan(previous?.events.orEmpty(), previous?.vacations.orEmpty(), today, previous?.exams.orEmpty())
        val plan = planWeekFetches(
            if (planSpan != null) mondaysBetween(planSpan.start, planSpan.end) else emptyList(),
            // Retry timing follows every attempt, so an unread week is not requested on every sync.
            previous?.weekFetched.orEmpty() + confirmedLessonStamps(previous?.events.orEmpty(), previous?.weekFetched.orEmpty(), previous?.weekRead.orEmpty()),
            previous?.icalFetchedAt.orEmpty(),
            java.time.Instant.parse(fetchedNow),
            today,
            icalAvailable,
            emptyWeeks = previous?.weekRead.orEmpty().keys.filterTo(HashSet()) { week ->
                previous?.events.orEmpty().none { it.isLesson() && weekMondayKey(it.start) == week }
            },
            // Asked before but never confirmed (an empty answer without proof): ask again soon.
            unreadWeeks = previous?.weekFetched.orEmpty().keys.filterTo(HashSet()) { it !in previous?.weekRead.orEmpty() },
        )
        val discovered = findSchedulerUrl(planHtml, root)
        val fromPlan = parseSchedulerNote(planNote)
        val callerMain = onMainThread()
        var parseFailed = false
        val parseStarted = System.nanoTime()
        trace("parse stundenplan begin mainThread=$callerMain bytes=${planHtml.length} tables=${tableCount(planHtml)} weeksRequested=${plan.fetch.size} $context")
        trace("scheduler source=${if (discovered != null) "page" else "built"} weeks=${plan.fetch.size} ical=${plan.fetchIcal} domEvents=${fromPlan.second.size}")
        fun <T> offMain(label: String, seconds: Long = 8, block: () -> T): T? {
            if (callerMain) {
                parseFailed = true
                trace("parse $label skipped reason=main-thread $context")
                return null
            }
            val future = timetableParse.submit(Callable<T> { block() })
            return try {
                future.get(seconds, TimeUnit.SECONDS)
            } catch (timeout: TimeoutException) {
                future.cancel(true)
                parseFailed = true
                trace("parse $label timeout durationMs=${seconds * 1000} mainThread=false $context")
                null
            } catch (error: Exception) {
                val cause = (error as? java.util.concurrent.ExecutionException)?.cause ?: error
                parseFailed = true
                trace("parse $label failed ${cause.javaClass.simpleName} mainThread=false $context")
                null
            }
        }
        val canFetch = oauthPage == null && !sawSessionProblem && planHtml.isNotBlank() && id.isNotBlank() && transid.isNotBlank() && planError.isBlank()
        val lessonWeeks = linkedMapOf<java.time.LocalDate, List<ch.fasrv.fanotes.schulnetz.AgendaEvent>>()
        val examWeeks = linkedMapOf<java.time.LocalDate, List<ch.fasrv.fanotes.schulnetz.AgendaEvent>>()
        val checkedEmpty = mutableSetOf<java.time.LocalDate>()
        var currentEmptyUsable = false
        /** True once the scheduler itself returned lessons for some week in this read. */
        var schedulerGaveLessons = false
        val examStamps = previous?.examWeekFetched.orEmpty().toMutableMap()
        val examEmpty = mutableListOf<String>()
        // One request for the school year (or, when only near weeks are due, for them) instead of one per week.
        var rangeLessonsUsed = false
        var yearMode = false
        var rangeTermine: List<ch.fasrv.fanotes.schulnetz.AgendaEvent>? = null
        var rangeSpanUsed: WeekSpan? = null
        var examSchedulerAnswered = false
        /** The timetable is hidden in schulNetz and was not switched on: no lesson week is read, replaced or stamped. */
        var lessonsUnread = false
        /** Hidden types this read could not see; null when this read does not decide them (the stored value stays). */
        var hiddenRead: List<String>? = null
        // Types switched on and not yet seen off again, by this read or an earlier one: the caller's stored list.
        val pending = AGENDA_TOGGLE_CODES.filterTo(linkedSetOf()) { it in restoreAgenda }
        // A toggle without an answer may take effect any time later: its type stays stored for the next read's look.
        val lateToggles = mutableSetOf<String>()
        // Types seen off on a 22202 page opened after the first lesson week, before this read switched anything back:
        // another reader (the server) hid them meanwhile.
        var hiddenMeanwhile = emptyList<String>()
        var looked = false
        var rechecked = false
        var switchedBack = false
        /** One plain look at 22202 for [hiddenMeanwhile]; null when this read has no usable page. */
        var lookAgain: (() -> Unit)? = null
        val spanWeekKeys: Set<String>? = knownSpan?.let { span -> mondaysBetween(span.start, span.end).mapTo(HashSet()) { it.toString() } }
        /** The request for the due weeks: always the school year, as on the server (one request, the Termine with it). */
        @Suppress("UNUSED_PARAMETER")
        fun rangeFor(fetchWeeks: List<java.time.LocalDate>): Pair<Boolean, WeekSpan> =
            true to ch.fasrv.fanotes.schulnetz.schoolYearRange(today, knownSpan ?: planSpan)
        /** A week outside the page's semester span is never stamped (the next semester is not published). */
        fun spanStampable(monday: java.time.LocalDate, year: Boolean) = !year || spanWeekKeys == null || monday.toString() in spanWeekKeys
        /** An empty week proves a free week only inside the span (a near read has no further weeks than the planned ones). */
        fun provableEmpty(monday: java.time.LocalDate, year: Boolean) = !year || (spanWeekKeys != null && monday.toString() in spanWeekKeys)
        /**
         * One lesson request for [fetchWeeks]. null (the weeks are then read one by one, as before) when the answer is not
         * usable: HTTP error, no closing </data>, no lessons although the weeks are asked for, or a parse that took too long.
         * Nothing stored is touched from here.
         */
        fun readRangeLessons(fetchWeeks: List<java.time.LocalDate>, lessonTransid: String): RangeLessons? {
            val (year, range) = rangeFor(fetchWeeks)
            val mondays = mondaysBetween(range.start, range.end)
            val covered = mondays.mapTo(HashSet()) { it.toString() }
            val errorsBefore = errors.size
            val body = get(schedulerUrl(root, id, lessonTransid, today.toString(), range.start.toString(), range.end.plusDays(1).toString()), "scheduler", "scheduler")
            val complete = ch.fasrv.fanotes.schulnetz.rangeAnswerComplete(body)
            val failedBefore = parseFailed
            val parsed = if (complete && schedulerWeekLoaded(body)) offMain("scheduler-xml", RANGE_PARSE_SECONDS) { parseSchedulerXml(body) } else null
            val inRange = parsed?.filter { weekMondayKey(it.start) in covered }.orEmpty()
            val lessonCount = inRange.count { it.isLesson() }
            trace("scheduler range=${if (year) "year" else "near"} weeks=${mondays.size} bytes=${body.length} complete=$complete events=${parsed?.size ?: -1} inRange=${inRange.size} lessons=$lessonCount $context")
            if (parsed == null || lessonCount == 0) {
                // The weeks are asked one by one next: a failure of this request is not a failure of the read.
                if (oauthPage == null && !sawSessionProblem) {
                    while (errors.size > errorsBefore) errors.removeAt(errors.size - 1)
                    if (!failedBefore) parseFailed = false
                }
                return null
            }
            val byWeek = inRange.groupBy { weekMondayKey(it.start) }
            val weeks = linkedMapOf<java.time.LocalDate, List<ch.fasrv.fanotes.schulnetz.AgendaEvent>>()
            val empty = linkedSetOf<java.time.LocalDate>()
            var currentEmpty = false
            for (monday in mondays) {
                val found = byWeek[monday.toString()]
                if (!found.isNullOrEmpty()) { weeks[monday] = found; continue }
                if (!provableEmpty(monday, year)) continue
                if (monday == weekMonday(today)) currentEmpty = true else empty += monday
            }
            val termine = if (year) ch.fasrv.fanotes.schulnetz.termineFromRange(parsed.filter { event ->
                eventDate(event.start)?.let { !it.isBefore(range.start) && !it.isAfter(range.end) } == true
            }) else null
            return RangeLessons(year, range, weeks, empty, currentEmpty, termine)
        }
        /** The exam plan for [fetchWeeks] in one request. True when its answer was complete and read; the weeks are then not asked one by one. */
        fun readRangeExams(fetchWeeks: List<java.time.LocalDate>, examTransid: String): Boolean {
            val (year, range) = rangeFor(fetchWeeks)
            val mondays = mondaysBetween(range.start, range.end)
            val covered = mondays.mapTo(HashSet()) { it.toString() }
            val errorsBefore = errors.size
            val body = get(examSchedulerUrl(root, id, examTransid, today.toString(), range.start.toString(), range.end.plusDays(1).toString()), "pruefungen-xml", "21312")
            val complete = ch.fasrv.fanotes.schulnetz.rangeAnswerComplete(body)
            val failedBefore = parseFailed
            val parsed = if (!complete) null else if (!schedulerWeekLoaded(body)) emptyList() else offMain("exam-xml", RANGE_PARSE_SECONDS) {
                parseSchedulerXml(body).map { event -> event.copy(eventType = if (event.eventType.isBlank() || event.eventType == "lesson") "exam" else event.eventType) }
            }
            trace("pruefungen range=${if (year) "year" else "near"} weeks=${mondays.size} bytes=${body.length} complete=$complete events=${parsed?.size ?: -1} $context")
            if (parsed == null) {
                if (oauthPage == null && !sawSessionProblem) {
                    while (errors.size > errorsBefore) errors.removeAt(errors.size - 1)
                    if (!failedBefore) parseFailed = false
                }
                return false
            }
            val byWeek = parsed.filter { weekMondayKey(it.start) in covered }.groupBy { weekMondayKey(it.start) }
            for (monday in mondays) {
                val found = byWeek[monday.toString()]
                if (!found.isNullOrEmpty()) {
                    examWeeks[monday] = found
                    if (spanStampable(monday, year)) examStamps[monday.toString()] = fetchedNow
                    examSchedulerAnswered = true
                } else if (provableEmpty(monday, year) && previous?.exams.orEmpty().none { weekMondayKey(it.start) == monday.toString() }) {
                    examEmpty += monday.toString()
                }
            }
            return true
        }
        if (canFetch && !callerMain) {
            // Schulnetz mints a new transid with every page and prints it into that page's links and
            // its own scheduler call (loadStundenplanReal). The scheduler answers only with that fresh
            // transid; the one in the request URL returns an empty <data></data>. So open each page
            // again right before its weeks and use the transid it printed: first Stundenplan, then
            // Prüfungsplan, each with its own.
            // The most recently loaded 22202 page: every type toggle takes its link from it, after a state check there.
            var latestPlan = if (agendaPlanPage(planHtml)) planHtml else ""
            fun reopen(pageId: String, label: String): String {
                val body = get(pageUrl(root, pageId, id, transid), label, pageId)
                if (pageId == "22202") latestPlan = if (agendaPlanPage(body)) body else ""
                val printed = schedulerTransid(body, pageId)
                // Source only, never the value.
                trace("scheduler transid page=$pageId source=${if (printed != null) "page-scheduler" else "session"} $context")
                return printed ?: transid
            }
            /** A plain read of 22202 through the general guard: the latest page for a state check. */
            fun reloadPlan(): Boolean {
                val body = get(pageUrl(root, "22202", id, transid), "stundenplan-typen", "22202")
                latestPlan = if (agendaPlanPage(body)) body else ""
                return latestPlan.isNotEmpty()
            }
            fun sessionUsable() = oauthPage == null && !sawSessionProblem
            /**
             * The only request of a read that changes something in schulNetz: one Agenda type toggle of 22202 (its GET
             * flips a stored per-user preference). Never through [get]: only a URL [agendaToggleAllowed] accepts for
             * [page] and this session, one attempt, no retry here. Returns (sent, the 22202 page it answered with or "").
             */
            fun sendToggle(url: String, page: String): Pair<Boolean, String> {
                val send = toggler ?: return false to ""
                if (!agendaToggleAllowed(url, page, id, root)) {
                    trace("blocked agenda-toggle $context")
                    return false to ""
                }
                trace("request agenda-toggle page=22202 $context")
                val code = AGENDA_TOGGLE_CODES.first { url.endsWith("eventtype=$it") || url.contains("eventtype=$it&") }
                val loaded = try {
                    send(url)
                } catch (error: Exception) {
                    lateToggles += code
                    trace("exception agenda-toggle ${error.javaClass.simpleName} $context")
                    return true to ""
                }
                if (loaded.status == 0) lateToggles += code
                val planPage = loaded.error == null && loaded.status in 200..299 &&
                    classifySchulnetzPage(loaded.finalUrl.ifBlank { url }, loaded.body).problem == SessionProblem.NONE && agendaPlanPage(loaded.body)
                trace("result agenda-toggle status=${loaded.status} plan=$planPage bytes=${loaded.body.length} $context")
                if (!planPage) return true to ""
                adopt(loaded)
                return true to loaded.body
            }
            fun savePending(): Boolean = agendaPending != null && runCatching { agendaPending(pending.toSet()) }.getOrDefault(false)
            /** [code] was seen off on a 22202 page. If storing that fails, the next read sees it off again and clears it. */
            fun settled(code: String) {
                if (code in lateToggles || !pending.remove(code)) return
                if (!savePending()) trace("agenda-toggle $code pending save failed $context")
            }
            fun lookForHidden() {
                looked = true
                hiddenMeanwhile = AGENDA_TOGGLE_CODES.filter { agendaToggleState(latestPlan, it) == AgendaToggleState.OFF }
            }
            lookAgain = { if (sessionUsable() && runCatching { reloadPlan() }.getOrDefault(false)) lookForHidden() }
            // The timetable page was the last page opened, so the transid it printed is still the fresh one.
            val printed = schedulerTransid(planHtml, "22202")
            trace("scheduler transid page=22202 source=${if (printed != null) "page-scheduler" else "session"} $context")
            var lessonTransid = if (plan.fetch.isNotEmpty()) printed ?: reopen("22202", "stundenplan-wochen") else transid
            // Types hidden in schulNetz: switched on for the scan (in AGENDA_TOGGLE_CODES order, each link from the latest
            // 22202 page after a state check there) and back off afterwards. A type that could not be switched on is
            // "unread hidden": its stored data is kept and the planner says why.
            val hiddenAtStart = AGENDA_TOGGLE_CODES.filter { agendaToggleState(latestPlan, it) == AgendaToggleState.OFF }
            val mayToggle = toggler != null && agendaPending != null && plan.fetch.isNotEmpty() && sessionUsable()
            for (code in pending.toList()) if (agendaToggleState(latestPlan, code) == AgendaToggleState.OFF) settled(code)
            val unreadHidden = if (mayToggle) linkedSetOf() else hiddenAtStart.toCollection(linkedSetOf())
            var stopped = false
            var toggled = false
            val storedLessonWeeks = previous?.events.orEmpty().filter { it.isLesson() }.mapNotNullTo(HashSet()) { weekMondayKey(it.start) }
            // The switching itself is inside the try: whatever fails after the first toggle, the restore runs.
            try {
                for (code in if (mayToggle) hiddenAtStart else emptyList()) {
                    if (stopped || !sessionUsable()) { unreadHidden += code; continue }
                    // A type shown meanwhile is not flipped.
                    if (agendaToggleState(latestPlan, code) == AgendaToggleState.ON) continue
                    val url = if (agendaToggleState(latestPlan, code) == AgendaToggleState.OFF) agendaToggleUrl(latestPlan, code, root, id) else null
                    if (url != null) {
                        // Stored first: whatever happens to this process from here on, a later read switches the type off again.
                        pending += code
                        if (!savePending()) {
                            pending -= code
                            unreadHidden += code
                            stopped = true
                            trace("agenda-toggle $code on skipped pending save failed $context")
                            continue
                        }
                    }
                    val (sent, page) = if (url != null) sendToggle(url, latestPlan) else false to ""
                    if (url != null && !sent) settled(code)
                    // Whatever the answer says, a sent toggle may (still) take effect: the restore below looks at the state again.
                    if (sent) { latestPlan = page; toggled = true }
                    // An answer that is not a 22202 page leaves the outcome open: read the plain page and look.
                    if (sent && page.isEmpty() && sessionUsable()) reloadPlan()
                    if (agendaToggleState(latestPlan, code) == AgendaToggleState.ON) {
                        trace("agenda-toggle $code on ok $context")
                    } else {
                        unreadHidden += code
                        stopped = true
                        trace("agenda-toggle $code on failed fallback $context")
                    }
                }
                if (toggled) lessonTransid = schedulerTransid(latestPlan, "22202") ?: transid
                lessonsUnread = "0_stp" in unreadHidden
                if (lessonsUnread && plan.fetch.isNotEmpty()) trace("hidden types=0_stp lessons kept $context")
                if (!lessonsUnread && plan.fetch.isNotEmpty() && oauthPage == null && !sawSessionProblem && !parseFailed) {
                    val attempt = readRangeLessons(plan.fetch, lessonTransid)
                    if (attempt != null) {
                        rangeLessonsUsed = true
                        yearMode = attempt.year
                        rangeSpanUsed = attempt.span
                        for ((monday, events) in attempt.weeks) lessonWeeks[monday] = events
                        checkedEmpty += attempt.emptyWeeks
                        currentEmptyUsable = attempt.currentEmpty
                        schedulerGaveLessons = true
                        // The appointments of the school year, unless their type was not readable in this read.
                        if (attempt.year && "5_trm" !in unreadHidden) rangeTermine = attempt.termine
                    }
                }
                for (monday in if (lessonsUnread || rangeLessonsUsed) emptyList() else plan.fetch) {
                    if (oauthPage != null || sawSessionProblem || parseFailed) break
                    val max = monday.plusDays(7)
                    val curr = if (monday == weekMonday(today)) today.toString() else monday.toString()
                    val lessonBody = get(schedulerUrl(root, id, lessonTransid, curr, monday.toString(), max.toString()), "scheduler", "scheduler")
                    val parsedWeek = if (schedulerWeekLoaded(lessonBody)) offMain("scheduler-xml") { parseSchedulerXml(lessonBody) } else emptyList()
                    // Only lessons inside the requested week answer for it. An answer for another week
                    // must not empty this one; the week then stays unread and is asked again.
                    val lessonParsed = parsedWeek?.filter { weekMondayKey(it.start) == monday.toString() }
                    val outside = (parsedWeek?.size ?: 0) - (lessonParsed?.size ?: 0)
                    // Shape only, no content: shows in the diagnostic log why a week has no lessons.
                    trace("scheduler week=$monday bytes=${lessonBody.length} loaded=${schedulerWeekLoaded(lessonBody)} usable=${schedulerBodyUsable(lessonBody)} lessons=${lessonParsed?.size ?: -1} outside=$outside $context")
                    if (lessonParsed == null) break
                    // The server may hide the timetable again while this read runs (it switched it on for its own scan):
                    // a week that had lessons and now has none is checked once on a plain 22202 page. Hidden then:
                    // this read's lesson weeks are not read.
                    if (!rechecked && agendaToggleState(latestPlan, "0_stp") == AgendaToggleState.ON && monday.toString() in storedLessonWeeks &&
                        lessonParsed.none { it.isLesson() } && schedulerBodyUsable(lessonBody)) {
                        rechecked = true
                        if (!reloadPlan()) {
                            if (!sessionUsable()) break
                            lessonTransid = transid
                            continue
                        }
                        lookForHidden()
                        if (agendaToggleState(latestPlan, "0_stp") == AgendaToggleState.OFF) {
                            lessonsUnread = true
                            trace("agenda-toggle 0_stp hidden meanwhile lessons kept $context")
                            break
                        }
                        lessonTransid = schedulerTransid(latestPlan, "22202") ?: transid
                    }
                    if (lessonParsed.isEmpty() && outside > 0) continue
                    if (lessonParsed.isNotEmpty()) { lessonWeeks[monday] = lessonParsed; schedulerGaveLessons = true }
                    else if (schedulerBodyUsable(lessonBody) && !schedulerWeekLoaded(lessonBody)) {
                        if (monday != weekMonday(today)) checkedEmpty += monday else currentEmptyUsable = true
                    }
                }
            } finally {
                val restoreCodes = AGENDA_TOGGLE_CODES.filter { it in pending }
                switchedBack = restoreCodes.isNotEmpty()
                // Back off, even when a week failed: only the codes a read switched on, each after a state check
                // on a freshly read 22202 page (the server may have switched a type off meanwhile), at most one retry,
                // never a toggle of a type that already is what it was.
                if (restoreCodes.isNotEmpty() && sessionUsable()) runCatching { if (reloadPlan()) lookForHidden() }.onFailure { latestPlan = "" }
                for (code in restoreCodes) {
                    var done = false
                    var attempt = 0
                    while (attempt < 2 && !done) {
                        if (!sessionUsable()) break
                        if (attempt > 0) trace("agenda-toggle $code off retry $context")
                        attempt += 1
                        if (latestPlan.isEmpty() && !runCatching { reloadPlan() }.getOrDefault(false)) break
                        val state = agendaToggleState(latestPlan, code)
                        if (state == AgendaToggleState.OFF) {
                            done = true
                            trace("agenda-toggle $code off already $context")
                            break
                        }
                        val url = if (state == AgendaToggleState.ON) agendaToggleUrl(latestPlan, code, root, id) else null
                        if (url == null) break
                        val (sent, page) = sendToggle(url, latestPlan)
                        if (sent) latestPlan = page
                        if (agendaToggleState(page, code) == AgendaToggleState.OFF) {
                            done = true
                            trace("agenda-toggle $code off ok $context")
                        }
                    }
                    if (done) settled(code) else trace("agenda-toggle $code off failed $context")
                }
            }
            if (lessonsUnread) {
                lessonWeeks.clear()
                checkedEmpty.clear()
                currentEmptyUsable = false
                schedulerGaveLessons = false
            }
            // Only a read that scanned the weeks says which types it could not see; otherwise the stored value stays.
            if (plan.fetch.isNotEmpty()) hiddenRead = (unreadHidden + if (lessonsUnread) setOf("0_stp") else emptySet()).toSortedSet().toList()
            val examTransid = if (plan.fetch.isNotEmpty() && oauthPage == null && !sawSessionProblem && !parseFailed) reopen("21312", "pruefungen-wochen") else transid
            var examRangeUsed = false
            if (plan.fetch.isNotEmpty() && oauthPage == null && !sawSessionProblem && !parseFailed && examTransid.isNotBlank()) {
                examRangeUsed = readRangeExams(plan.fetch, examTransid)
            }
            for (monday in if (examRangeUsed) emptyList() else plan.fetch) {
                if (oauthPage != null || sawSessionProblem || parseFailed) break
                val max = monday.plusDays(7)
                val curr = if (monday == weekMonday(today)) today.toString() else monday.toString()
                val examBody = get(examSchedulerUrl(root, id, examTransid, curr, monday.toString(), max.toString()), "pruefungen-xml", "21312")
                val examParsed = if (schedulerWeekLoaded(examBody)) {
                    offMain("exam-xml") {
                        parseSchedulerXml(examBody).map { event ->
                            event.copy(eventType = if (event.eventType.isBlank() || event.eventType == "lesson") "exam" else event.eventType)
                        }
                    }
                } else {
                    emptyList()
                }
                if (examParsed == null) break
                if (examParsed.isNotEmpty()) {
                    examWeeks[monday] = examParsed
                    examStamps[monday.toString()] = fetchedNow
                    examSchedulerAnswered = true
                } else if (schedulerBodyUsable(examBody) && !schedulerWeekLoaded(examBody) &&
                    previous?.exams.orEmpty().none { weekMondayKey(it.start) == monday.toString() }) {
                    examEmpty += monday.toString()
                }
            }
            // A bare <data></data> is also what a stale transid returns: an empty exam week only counts
            // when a scheduler of this read returned something.
            if (examSchedulerAnswered || schedulerGaveLessons) for (week in examEmpty) examStamps[week] = fetchedNow
        } else if (canFetch) {
            parseFailed = true
        }
        val currentMonday = weekMonday(today)
        // The lessons the page itself drew only stand in when this week has none stored yet. They can
        // be a partial view (one day, the visible part), so they never replace a scheduler read.
        val storedThisWeek = previous?.events.orEmpty().any { it.isLesson() && weekMondayKey(it.start) == currentMonday.toString() }
        var drawnOnly = false
        if (currentMonday !in lessonWeeks && canFetch && !parseFailed && !storedThisWeek && !lessonsUnread) {
            val fallback = offMain("stundenplan-html") {
                val rendered = parseRenderedTimetable(planHtml)
                when {
                    rendered.isNotEmpty() -> rendered
                    fromPlan.second.isNotEmpty() -> fromPlan.second
                    else -> parseTimetableHtml(planHtml)
                }
            }
            val drawn = fallback?.filter { weekMondayKey(it.start) == currentMonday.toString() }.orEmpty()
            if (drawn.isNotEmpty()) {
                lessonWeeks[currentMonday] = drawn
                drawnOnly = true
            }
        }
        if (currentMonday !in examWeeks && exams.value.isNotEmpty() && !parseFailed && planError.isBlank()) examWeeks[currentMonday] = exams.value
        val expectedPlan = oauthPage == null && !sawSessionProblem && id.isNotBlank() && transid.isNotBlank()
        val timetableFailed = planError.isNotBlank() || parseFailed || (expectedPlan && planHtml.isBlank())
        if (timetableFailed) {
            lessonWeeks.clear()
            examWeeks.clear()
            checkedEmpty.clear()
            examStamps.clear()
            examStamps.putAll(previous?.examWeekFetched.orEmpty())
        }
        val refreshedLessons = lessonWeeks.keys.map { it.toString() }.toSet()
        trace("parse stundenplan end weeksRequested=${plan.fetch.size} weeksReceived=${refreshedLessons.size} durationMs=${(System.nanoTime() - parseStarted) / 1_000_000} mainThread=$callerMain bytes=${planHtml.length} tables=${tableCount(planHtml)} $context")
        var events = overlayLessons(previous?.events.orEmpty(), lessonWeeks.values.flatten(), refreshedLessons)
        var span = knownSpan
        var icalAt = previous?.icalFetchedAt.orEmpty()
        val stamps = previous?.weekFetched.orEmpty().toMutableMap()
        val reads = previous?.weekRead.orEmpty().toMutableMap()
        if (reads.isEmpty()) {
            for ((week, stamp) in confirmedLessonStamps(previous?.events.orEmpty(), stamps, emptyMap())) reads[week] = stamp
        }
        // A timetable hidden in schulNetz and not switched on was not read: no week is stamped fetched or read.
        if (canFetch && !timetableFailed && !lessonsUnread) {
            for (monday in refreshedLessons) {
                // A week outside the semester span (a school-year read can hold the next one) is used but never stamped as read.
                if (rangeLessonsUsed && !spanStampable(java.time.LocalDate.parse(monday), yearMode)) continue
                stamps[monday] = fetchedNow
                // What the page drew is not a scheduler read; the scheduler is asked again next time.
                if (!(drawnOnly && monday == currentMonday.toString())) reads[monday] = fetchedNow
            }
            // An empty answer proves a free week only when the scheduler gave lessons for another
            // week in this read, or the week is a holiday. Otherwise the week stays "not loaded".
            val proven = schedulerGaveLessons
            val vacations = previous?.vacations.orEmpty()
            for (monday in checkedEmpty) {
                stamps[monday.toString()] = fetchedNow
                if (ch.fasrv.fanotes.schulnetz.emptyWeekCountsAsRead(monday, proven, vacations)) reads[monday.toString()] = fetchedNow
            }
            if (currentMonday !in lessonWeeks && currentEmptyUsable && ch.fasrv.fanotes.schulnetz.emptyWeekCountsAsRead(currentMonday, proven, vacations)) reads[currentMonday.toString()] = fetchedNow
            if (!proven && plan.fetch.isNotEmpty()) {
                val cleaned = ch.fasrv.fanotes.schulnetz.withoutUnprovenEmptyReads(reads, events, vacations)
                reads.clear(); reads.putAll(cleaned)
            }
        }
        var icalExams = emptyList<ch.fasrv.fanotes.schulnetz.AgendaEvent>()
        if (canFetch && !timetableFailed && plan.fetchIcal && icalAvailable) {
            val body = get(icalUrl.orEmpty(), "ical", "ical")
            if (icalBodyUsable(body)) {
                val parsed = offMain("ical") { parseIcs(body) }
                if (parsed != null) {
                    icalAt = fetchedNow
                    if (htmlSpan == null) spanOfEvents(parsed)?.let { span = it }
                    val covered = if (span != null) mondaysBetween(span.start, span.end).map { it.toString() }.toSet() else parsed.mapNotNull { weekMondayKey(it.start) }.toSet()
                    // iCal only replaces lessons in weeks it has lessons for; a feed without lessons
                    // for a week (or without any) must not empty the scheduler's weeks.
                    val icalLessonWeeks = parsed.filter { it.isLesson() }.mapNotNull { weekMondayKey(it.start) }.toSet()
                    // The timetable hidden in schulNetz and not switched on: lessons are kept, from no source.
                    if (!lessonsUnread) events = overlayLessons(events, parsed, (covered intersect icalLessonWeeks) - refreshedLessons)
                    icalExams = parsed.filter { it.isExamLike() && weekMondayKey(it.start) !in examWeeks.keys.map { week -> week.toString() }.toSet() }
                    for (monday in covered) if (icalExams.any { weekMondayKey(it.start) == monday } ||
                        previous?.exams.orEmpty().none { weekMondayKey(it.start) == monday }) examStamps[monday] = fetchedNow
                }
            }
        }
        // The school-year answer holds every appointment of the range: it replaces the stored ones (the old Terminliste rows
        // included) from its start to its end. Without such an answer the stored appointments stay as they are.
        var termineAt = previous?.termineFetchedAt.orEmpty()
        var termineRead = rangeTermine
        val termineSpan = rangeSpanUsed
        if (termineRead != null && termineSpan != null) {
            // One answer is built from one state of the type switches: with the Termine type hidden (also by another reader
            // just then) it holds none at all. So an answer with appointments is complete, and one without any says
            // nothing while some are stored in its range: those stay, and so does their stamp.
            val storedInRange = previous?.events.orEmpty().any { event ->
                !event.isLesson() && !event.isExamLike() && eventDate(eventDay(event))?.let { !it.isBefore(termineSpan.start) && !it.isAfter(termineSpan.end) } == true
            }
            if (termineRead.isEmpty() && storedInRange) termineRead = null
        }
        if (termineRead != null && termineSpan != null && canFetch && !timetableFailed) {
            events = ch.fasrv.fanotes.schulnetz.replaceAppointments(events, termineRead, termineSpan)
            termineAt = fetchedNow
        }
        trace("termine range=${termineRead?.size ?: -1} stamped=${termineAt == fetchedNow} $context")
        // An exam listed both in the timetable and in the overview is one exam.
        var examEvents = dedupeExams(mergeExamsById(
            mergeExamsById(
                overlayDated(previous?.exams.orEmpty(), examWeeks.values.flatten(), examWeeks.keys.map { it.toString() }.toSet()),
                lessonWeeks.values.flatten().filter { it.isExamLike() },
            ),
            icalExams,
        ))
        // An exam only the timetable feed lists also goes missing when its type is hidden, or was hidden by another reader
        // during this read. Only when one is missing, and no 22202 page was opened after the weeks yet, one plain look.
        val vanished = if (timetableFailed || sawSessionProblem || oauthPage != null) emptyList()
        else ch.fasrv.fanotes.schulnetz.vanishedExams(previous?.exams.orEmpty(), examEvents, examWeeks.keys.map { it.toString() }.toSet())
        // A week whose timetable this read did not ask for says nothing about its exams either.
        val (asked, unasked) = vanished.partition { weekMondayKey(it.start) in plan.fetch.map { week -> week.toString() } }
        if (asked.isNotEmpty()) {
            // After this read's own switching back, or a check that failed, a new look would say nothing about the weeks.
            if (!looked && !rechecked && !switchedBack && hiddenRead.isNullOrEmpty()) lookAgain?.invoke()
            val hidden = (hiddenRead.orEmpty() + hiddenMeanwhile).toSortedSet().toList()
            // Hidden, or the look itself failed: missing proves nothing, the stored exams stay.
            if (hidden.isNotEmpty() || !looked) {
                examEvents = dedupeExams(examEvents + asked)
                if (hiddenRead != null) hiddenRead = hidden
                trace("hidden types=${hidden.joinToString(",").ifBlank { "unknown" }} exams kept=${asked.size} $context")
            }
        }
        if (unasked.isNotEmpty()) examEvents = dedupeExams(examEvents + unasked)
        val messages = startMessages(pages["1"].orEmpty(), previous, sawSessionProblem)
        if (events.isEmpty() && planHtml.length > 1000 && !planHtml.contains("dhx_cal_container") && !timetableFailed) {
            errors += "Stundenplan: Seite geladen, aber nicht lesbar"
        }
        val blocked = sawSessionProblem || pages["1"].isNullOrBlank()
        val snapshot = keepStoredRead(
            previous,
            SchulnetzSnapshot(
                fetchedAt = fetchedNow,
                grades = grades.value,
                events = events,
                exams = examEvents,
                // Only the start page says until when an open absence must be excused.
                absences = ch.fasrv.fanotes.schulnetz.withExcuseDeadlines(absences.value.absences, ch.fasrv.fanotes.schulnetz.parseStartExcuseDeadlines(pages["1"].orEmpty())),
                absenceQuota = absences.value.quota,
                absenceRemaining = absences.value.remaining,
                absenceParser = if (absences.value.read) ch.fasrv.fanotes.schulnetz.ABSENCE_PARSER_VERSION else 0,
                messages = messages,
                konto = parseKontoauszug(pages["21411"].orEmpty()),
                kontoSaldo = parseKontoSaldo(pages["21411"].orEmpty()),
                startMessages = parseStartMessages(pages["1"].orEmpty()),
                teacherAbsences = ch.fasrv.fanotes.schulnetz.teacherAbsenceRead(pages["1"].orEmpty(), fetchedNow),
                readErrors = errors,
                weekFetched = stamps,
                examWeekFetched = examStamps,
                weekRead = reads,
                weekSpanStart = span?.start?.toString().orEmpty(),
                weekSpanEnd = span?.end?.toString().orEmpty(),
                icalFetchedAt = icalAt,
                gradeParser = ch.fasrv.fanotes.schulnetz.GRADE_PARSER_VERSION,
                hiddenTypes = hiddenRead ?: previous?.hiddenTypes.orEmpty(),
                termineFetchedAt = termineAt,
                unreleasedGrades = gradesScan?.unreleased,
            ),
            blocked = blocked,
            timetableFailed = timetableFailed,
            okPages = okPages,
            gradesComplete = !pages["21311"].isNullOrBlank() && grades.error == null,
        ).withOwnExams() // the class overview lists the whole Abteilung; keep the student's courses
        trace("parsed grades=${snapshot.grades.size} absences=${snapshot.absences.size} exams=${snapshot.exams.size} events=${snapshot.events.size} termine=${snapshot.events.count { !it.isLesson() && !it.isExamLike() }} weeks=${if (timetableFailed) 0 else refreshedLessons.size} okPages=$okPages oauth=${oauthPage.orEmpty()} blocked=$blocked timetableFailed=$timetableFailed errors=${errors.size} $context")
        val problem = when {
            oauthPage != null -> SessionProblem.OAUTH_FAILED
            forbiddenPage != null -> SessionProblem.FORBIDDEN
            errors.any { it == "Bei Schulnetz neu anmelden" } -> SessionProblem.INTERACTIVE
            errors.any { it.contains("IP-Adresse") } -> SessionProblem.IP_REJECTED
            errors.any { it == sessionProblemText(SessionProblem.REJECTED) } -> SessionProblem.REJECTED
            errors.any { it.contains("abgelaufen") } -> SessionProblem.INACTIVITY
            errors.any { it.contains("Anmeldung") } -> SessionProblem.LOGIN_WALL
            else -> SessionProblem.NONE
        }
        val reported = if (problem == SessionProblem.INTERACTIVE) snapshot.copy(readErrors = listOf("Bei Schulnetz neu anmelden")) else snapshot
        return WebBundle(reported, problem, debug, WebSession(root, "", id, transid), okPages, oauthPage, captured, forbiddenPage, pending.toSet(), pages.filterValues { it.isNotBlank() }.keys.toSet())
    }

    private fun startMessages(startHtml: String, previous: SchulnetzSnapshot?, failed: Boolean = false): List<ch.fasrv.fanotes.schulnetz.SchoolMessage> {
        val notes = parseStartMessages(startHtml).mapIndexed { index, text ->
            ch.fasrv.fanotes.schulnetz.SchoolMessage("start-$index", "Mitteilung", text, "")
        }
        val appointments = parseStartAppointments(startHtml).map {
            ch.fasrv.fanotes.schulnetz.SchoolMessage(it.id, "Termin", it.text, it.start)
        }
        if (failed && notes.isEmpty() && appointments.isEmpty()) return previous?.messages.orEmpty()
        val keptAppointments = if (appointments.isNotEmpty()) appointments else previous?.messages.orEmpty().filter { it.title == "Termin" }
        return notes + keptAppointments
    }

    private fun SchulnetzSnapshot?.storedSpan(): WeekSpan? {
        val snap = this ?: return null
        val start = snap.weekSpanStart.takeIf { it.isNotBlank() }?.let { runCatching { java.time.LocalDate.parse(it) }.getOrNull() } ?: return null
        val end = snap.weekSpanEnd.takeIf { it.isNotBlank() }?.let { runCatching { java.time.LocalDate.parse(it) }.getOrNull() } ?: return null
        if (end.isBefore(start)) return null
        return WeekSpan(start, end)
    }

    fun mergePage(snapshot: SchulnetzSnapshot, pageId: String, html: String): SchulnetzSnapshot = when (pageId) {
        "21311" -> readGradesPage(html).let { read ->
            snapshot.copy(grades = ch.fasrv.fanotes.schulnetz.keepGradeRead(snapshot.grades, read.value, read.error == null),
                gradesReadComplete = read.error == null && read.value.isNotEmpty())
        }
        "21111" -> snapshot.withAbsenceStatement(readAbsenceStatement(html).value)
        "21312" -> snapshot.copy(exams = readExamsPage(html).value.ifEmpty { snapshot.exams }).withOwnExams()
        // Appointments merge by id; lessons reuse ids across weeks and are never deduplicated by id.
        "21411" -> snapshot.copy(konto = parseKontoauszug(html).ifEmpty { snapshot.konto }, kontoSaldo = parseKontoSaldo(html).ifBlank { snapshot.kontoSaldo })
        "1" -> snapshot.copy(
            startMessages = parseStartMessages(html).ifEmpty { snapshot.startMessages },
            teacherAbsences = ch.fasrv.fanotes.schulnetz.newerTeacherAbsences(
                ch.fasrv.fanotes.schulnetz.teacherAbsenceRead(html, java.time.Instant.now().toString()),
                snapshot.teacherAbsences,
            ),
        )
        else -> snapshot
    }

    fun link(session: SchoolAuth, baseUrl: String, deviceId: String, tokens: SchulnetzTokens, displayName: String, hideGrades: Boolean): SchulnetzLinkState {
        val payload = buildString {
            append("{\"baseUrl\":").append(escapeJson(baseUrl))
            append(",\"deviceId\":").append(escapeJson(deviceId))
            append(",\"refreshToken\":").append(escapeJson(tokens.refreshToken))
            append(",\"accessToken\":").append(escapeJson(tokens.accessToken))
            append(",\"expiresIn\":").append(tokens.expiresInSeconds ?: 600)
            append(",\"displayName\":").append(escapeJson(displayName))
            if (hideGrades) append(",\"guessGrades\":true")
            append('}')
        }
        val (code, body) = fanotes("PUT", "/link", session, payload)
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
        return parseStatus(body)
    }

    /**
     * Disconnects the school on the server. The server keeps grade history only when [history] asks, and only for a
     * FaNotes account; with [hideGrades] (this phone hides new marks) the hidden grades stay hidden there.
     * [age] and [deviceOnly] are for a disconnect sent late: the seconds since the user made it, and that only a TAM
     * share may go. True when the server left a newer connection in place.
     */
    fun unlink(session: SchoolAuth, history: UnlinkHistory, hideGrades: Boolean = false, age: Long? = null, deviceOnly: Boolean = false): Boolean {
        val query = buildList {
            if (!session.guest && history != UnlinkHistory.NONE) {
                add("history=${history.query}")
                if (hideGrades) add("hidden=1")
            }
            if (age != null) add("age=$age")
            if (deviceOnly) add("only=device")
        }.joinToString("&")
        val (code, body) = fanotes("DELETE", if (query.isEmpty()) "/link" else "/link?$query", session, null)
        if (code !in 200..299 && code != 404) throw SchulnetzHttpException(code, errorMessage(body, code))
        return code != 404 && (parseJson(body) as? JsonValue.Obj)?.bool("superseded") == true
    }

    /** The changed and deleted grades the FaNotes account holds; none on an older server. */
    fun keptGrades(session: SchoolAuth): List<ch.fasrv.fanotes.schulnetz.GradeTrack> {
        val (code, body) = fanotes("GET", "/grade-history", session, null, client = interactiveHttp)
        if (code == 404) return emptyList()
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
        return ch.fasrv.fanotes.schulnetz.parseGradeTracks((parseJson(body) as? JsonValue.Obj)?.array("tracks"))
    }

    /** Deletes the account's grade history on the server, connected or not. */
    fun deleteGradeHistory(session: SchoolAuth) {
        val (code, body) = fanotes("DELETE", "/grade-history", session, null, client = interactiveHttp)
        if (code !in 200..299 && code != 404) throw SchulnetzHttpException(code, errorMessage(body, code))
    }

    /** Saves the alert settings; returns the server's settingsUpdatedAt (blank on an older server). */
    fun saveSettings(session: SchoolAuth, settings: NotifySettings): String {
        val payload = buildString {
            append("{\"enabled\":").append(settings.enabled)
            append(",\"grades\":").append(settings.grades)
            append(",\"gradeNew\":").append(settings.gradeNew)
            append(",\"gradeChanged\":").append(settings.gradeChanged)
            append(",\"timetable\":").append(settings.timetable)
            append(",\"lessonCancelled\":").append(settings.lessonCancelled)
            append(",\"lessonChanged\":").append(settings.lessonChanged)
            append(",\"exams\":").append(settings.exams)
            append(",\"examNew\":").append(settings.examNew)
            append(",\"examMoved\":").append(settings.examMoved)
            append(",\"examCancelled\":").append(settings.examCancelled)
            append(",\"examRoom\":").append(settings.examRoom)
            append(",\"absences\":").append(settings.absences)
            append(",\"events\":").append(settings.events)
            append(",\"appointmentNew\":").append(settings.appointmentNew)
            append(",\"messageNew\":").append(settings.messageNew)
            append(",\"deadlines\":").append(settings.deadlines)
            append(",\"guessGrades\":").append(settings.guessGrades)
            append(",\"commute\":").append(settings.commute)
            append(",\"commuteDelay\":").append(settings.commuteDelay)
            append(",\"commuteCancelled\":").append(settings.commuteCancelled)
            append(",\"commuteLessonEnd\":").append(settings.commuteLessonEnd)
            append('}')
        }
        val (code, body) = fanotes("PUT", "/settings", session, payload)
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
        return parseStatus(body).settingsUpdatedAt
    }

    // Pendelstrecken (fanotes-site/commute-api.md). Routes live on our server only; Schulnetz is never involved.

    private fun commuteGet(session: SchoolAuth, path: String): String {
        val (status, body) = fanotes("GET", path, session, null)
        if (status !in 200..299) throw SchulnetzHttpException(status, errorMessage(body, status))
        return body
    }

    private fun queryValue(value: String): String = java.net.URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    /** The saved routes and settings, as the server sent them. */
    fun commuteRaw(session: SchoolAuth): String = commuteGet(session, "/commute")

    /** Saves the whole list; the server cleans invalid fields and answers with what it kept. */
    fun saveCommuteRaw(session: SchoolAuth, body: String): String {
        val (status, answer) = fanotes("PUT", "/commute", session, body)
        if (status !in 200..299) throw SchulnetzHttpException(status, errorMessage(answer, status))
        return answer
    }

    fun commuteStops(session: SchoolAuth, query: String): List<ch.fasrv.fanotes.commute.Stop> =
        ch.fasrv.fanotes.commute.parseStops(commuteGet(session, "/commute/stops?q=${queryValue(query.trim())}"))

    /** Live boards for every route, or for [routeId] only. */
    fun commuteBoardRaw(session: SchoolAuth, routeId: String? = null): String =
        commuteGet(session, if (routeId.isNullOrBlank()) "/commute/board" else "/commute/board?route=${queryValue(routeId)}")

    /** Trips around [at] (ISO 8601) for browsing earlier and later. [arrive] plans backwards from [at]. */
    fun commuteTrips(session: SchoolAuth, routeId: String, at: String, arrive: Boolean): List<ch.fasrv.fanotes.commute.Trip> =
        ch.fasrv.fanotes.commute.parseTrips(commuteGet(session, "/commute/trips?route=${queryValue(routeId)}&at=${queryValue(at)}&timeType=${if (arrive) "arrive" else "depart"}"))

    /** The connection picker: trips from [at] for an unsaved or saved route. [path] comes from `connectionsPath`. */
    fun commuteConnections(session: SchoolAuth, path: String): List<ch.fasrv.fanotes.commute.Trip> =
        ch.fasrv.fanotes.commute.parseTrips(commuteGet(session, path))

    /** One connection with every stop, platforms and the vehicle position (connection detail). Null when the answer is unreadable. [back]: a trip of the way back. */
    fun commuteTripDetail(session: SchoolAuth, routeId: String, tripId: String, plannedDeparture: String, back: Boolean = false): ch.fasrv.fanotes.commute.TripDetail? =
        ch.fasrv.fanotes.commute.parseTripDetail(commuteGet(session, ch.fasrv.fanotes.commute.tripDetailPath(routeId, tripId, plannedDeparture, back)))

    /** Links a connection the phone reads itself (TAM): no school secret, the server never polls it. */
    fun linkDevice(session: SchoolAuth, baseUrl: String, deviceId: String, displayName: String, hideGrades: Boolean): SchulnetzLinkState {
        // Only a pairing sends this: the user's own action just now.
        val (code, body) = fanotes("PUT", "/link", session, deviceLinkBody(baseUrl, deviceId, displayName, hideGrades, signInAge = 0))
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
        return parseStatus(body)
    }

    /** The browser waiting behind a pairing code, or an exception with the server's status. */
    fun webPairInfo(session: SchoolAuth, code: String): WebPairInfo {
        val (status, body) = fanotes("GET", "/web-pair?code=${displayPairCode(code)}", session, null, client = interactiveHttp)
        if (status !in 200..299) throw SchulnetzHttpException(status, errorMessage(body, status))
        return parseWebPairInfo(body) ?: throw SchulnetzHttpException(status, errorMessage(body, status))
    }

    /** Asks the server for a code the app shows and the user types into the browser. */
    fun webPairOffer(session: SchoolAuth): WebPairOffer {
        val (status, body) = fanotes("POST", "/web-pair/offer", session, "{}", client = interactiveHttp)
        if (status !in 200..299) throw SchulnetzHttpException(status, errorMessage(body, status))
        return parseWebPairOffer(body) ?: throw SchulnetzHttpException(status, "Ungültige Antwort des Servers.")
    }

    /** Adds this connection to the pairing; [finish] approves it for the browser. */
    fun webPair(session: SchoolAuth, code: String, connectionId: String, label: String, provider: SchoolProvider, finish: Boolean, unrevealed: Collection<String>) {
        val (status, body) = fanotes("POST", "/web-pair", session, webPairBody(code, connectionId, label, provider, finish, unrevealed), client = interactiveHttp)
        if (status !in 200..299) throw SchulnetzHttpException(status, errorMessage(body, status))
    }

    fun webSessions(session: SchoolAuth): List<WebBrowserSession> {
        val (status, body) = fanotes("GET", "/web-sessions", session, null, client = interactiveHttp)
        if (status == 404) return emptyList()
        if (status !in 200..299) throw SchulnetzHttpException(status, errorMessage(body, status))
        return parseWebSessions(body)
    }

    fun revokeWebSession(session: SchoolAuth, id: String) {
        require(id.matches(Regex("^[A-Za-z0-9_-]{6,64}$")))
        val (status, body) = fanotes("DELETE", "/web-sessions/$id", session, null, client = interactiveHttp)
        if (status !in 200..299 && status != 404) throw SchulnetzHttpException(status, errorMessage(body, status))
    }

    /** The hidden-grade ledger; null on a server without it. */
    fun reveals(session: SchoolAuth): RevealLedger? {
        val (status, body) = fanotes("GET", "/reveals", session, null)
        if (status == 404) return null
        if (status !in 200..299) throw SchulnetzHttpException(status, errorMessage(body, status))
        return parseRevealLedger(body)
    }

    /** Union-merges ids into the server ledger and returns the merged ledger. */
    fun saveReveals(session: SchoolAuth, hidden: Collection<String>, revealed: Collection<String>): RevealLedger? {
        val (status, body) = fanotes("PUT", "/reveals", session, revealsBody(hidden, revealed))
        if (status == 404) return null
        if (status !in 200..299) throw SchulnetzHttpException(status, errorMessage(body, status))
        return parseRevealLedger(body)
    }

    /** Other classes and rooms (the school's PDF). Not available (404) for anything but the Alte Kanti. */
    fun classTimetables(session: SchoolAuth): ClassTimetableSummary {
        val (status, body) = fanotes("GET", "/timetables", session, null)
        if (status == 404) return ClassTimetableSummary()
        if (status !in 200..299) throw SchulnetzHttpException(status, errorMessage(body, status))
        return parseClassTimetableSummary(body)
    }

    fun roomTimetable(session: SchoolAuth, room: String): RoomWeek {
        require(isRoomName(room))
        val (status, body) = fanotes("GET", "/timetables/room/${java.net.URLEncoder.encode(room, "UTF-8").replace("+", "%20")}", session, null)
        if (status !in 200..299) throw SchulnetzHttpException(status, errorMessage(body, status))
        return parseRoomWeek(body) ?: throw SchulnetzHttpException(status, "Ungültige Antwort des Servers.")
    }

    /** Every room's lessons in one answer (the free-room finder); the raw body is returned so the app can cache it as is. */
    fun roomOccupancyBody(session: SchoolAuth): String {
        val (status, body) = fanotes("GET", "/timetables/rooms", session, null)
        if (status !in 200..299) throw SchulnetzHttpException(status, errorMessage(body, status))
        if (parseRoomOccupancy(body) == null) throw SchulnetzHttpException(status, "Ungültige Antwort des Servers.")
        return body
    }

    /** One class's week as data (rendered in the app's own timetable design). */
    fun classTimetable(session: SchoolAuth, code: String): ClassWeek {
        require(isClassCode(code))
        val (status, body) = fanotes("GET", "/timetables/class/$code", session, null)
        if (status !in 200..299) throw SchulnetzHttpException(status, errorMessage(body, status))
        return parseClassWeek(body) ?: throw SchulnetzHttpException(status, "Ungültige Antwort des Servers.")
    }

    /** Downloads one class page as PDF into [target] (written through a temporary file). */
    fun classTimetablePdf(session: SchoolAuth, code: String, target: java.io.File) {
        require(isClassCode(code))
        val request = Request.Builder().url("$SYNC_ORIGIN$SCHULNETZ_API_PATH/timetables/class/$code.pdf")
            .header("Authorization", "Bearer ${session.token}")
            .header(if (session.guest) "X-Kanti-Guest" else "X-FaNotes-Account", session.accountId)
            .header("Accept", "application/pdf")
            .build()
        requireBackgroundThread(request.method, request.url.toString())
        http.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw SchulnetzHttpException(response.code, "Der Stundenplan konnte nicht geladen werden (${response.code}).")
            val bytes = response.body?.bytes() ?: ByteArray(0)
            if (bytes.size < 8 || bytes.size > 5 * 1024 * 1024 || String(bytes, 0, 5, Charsets.ISO_8859_1) != "%PDF-") throw SchulnetzHttpException(response.code, "Ungültige Antwort des Servers.")
            target.parentFile?.mkdirs()
            val temporary = java.io.File(target.parentFile, target.name + ".part")
            temporary.writeBytes(bytes)
            if (!temporary.renameTo(target)) { temporary.delete(); throw java.io.IOException("rename failed") }
        }
    }

    /** [school]: this phone's school. The server refuses the read (409) when the account is linked to another. */
    fun snapshot(session: SchoolAuth, school: String = ""): String {
        val (code, body) = fanotes("GET", "/snapshot", session, null, school = school)
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
        return body
    }

    fun changes(session: SchoolAuth, since: Long, deviceKey: String = "", quick: Boolean = false, school: String = ""): String {
        val device = if (deviceKey.matches(Regex("^[a-f0-9]{32}$"))) "&device=$deviceKey" else ""
        val (code, body) = fanotes("GET", "/changes?since=$since$device", session, null, if (quick) quickHttp else http, school = school)
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
        return body
    }

    /** [pushKey]: this install's key; pushes then carry their notices sealed with it (see openPushPayload). */
    fun registerFcmToken(session: SchoolAuth, token: String, pushKey: String = "") {
        val keyPart = if (pushKey.isNotBlank()) ",\"key\":${escapeJson(pushKey)}" else ""
        val (code, body) = fanotes("PUT", "/push-token", session, "{\"token\":${escapeJson(token)}$keyPart}")
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
    }

    fun testPush(session: SchoolAuth) {
        val (code, body) = fanotes("POST", "/push/test", session, "{}")
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
    }

    /** Asks the server to deliver marked test changes to this device only. */
    fun probePush(session: SchoolAuth, token: String, scenario: String = "standard"): ProbeAck {
        val name = when (scenario) {
            "duplicate", "reorder" -> scenario
            else -> "standard"
        }
        val (code, body) = fanotes("POST", "/push/probe", session, "{\"token\":${escapeJson(token)},\"scenario\":${escapeJson(name)}}")
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
        val obj = parseJson(body) as? JsonValue.Obj
        return ProbeAck(
            serverAt = obj?.string("serverAt").orEmpty(),
            correlation = obj?.string("correlation").orEmpty(),
            scenario = obj?.string("scenario").orEmpty().ifBlank { name },
            count = obj?.double("count")?.toInt() ?: 0,
            probeRemaining = obj?.double("probeRemaining")?.toInt() ?: -1,
            clearRemaining = obj?.double("clearRemaining")?.toInt() ?: -1,
        )
    }

    /** Deletes this device's probe rows. School records and the revision stay. */
    fun clearProbe(session: SchoolAuth, token: String): ProbeClear {
        val (code, body) = fanotes("POST", "/push/probe/clear", session, "{\"token\":${escapeJson(token)}}")
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
        val obj = parseJson(body) as? JsonValue.Obj
        return ProbeClear(
            removed = obj?.double("removed")?.toInt() ?: 0,
            failed = obj?.bool("failed") == true,
        )
    }

    fun createGuest(): SchoolAuth {
        val (code, body) = call(
            "POST",
            "$SYNC_ORIGIN$SCHULNETZ_API_PATH/guest",
            mapOf(
                "Accept" to "application/json",
                "Accept-Language" to AppLanguage.acceptLanguage(),
                "Content-Type" to "application/json",
            ),
            "{}",
        )
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
        val obj = parseJson(body) as? JsonValue.Obj ?: throw SchulnetzHttpException(code, "Anfrage fehlgeschlagen ($code).")
        val accountId = obj.string("accountId").orEmpty()
        val token = obj.string("token").orEmpty()
        if (!accountId.matches(Regex("^[a-f0-9]{32}$")) || !token.matches(Regex("^[A-Za-z0-9_-]{40,80}$"))) {
            throw SchulnetzHttpException(code, "Anfrage fehlgeschlagen ($code).")
        }
        return SchoolAuth(accountId, token, guest = true)
    }

    fun adopt(session: SchoolAuth, guestId: String, guestToken: String, hideGrades: Boolean): Long {
        val hide = if (hideGrades) ",\"guessGrades\":true" else ""
        val (code, body) = fanotes("POST", "/adopt", session, "{\"guestAccountId\":${escapeJson(guestId)},\"guestToken\":${escapeJson(guestToken)}$hide}")
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
        return (parseJson(body) as? JsonValue.Obj)?.double("revision")?.toLong() ?: 0L
    }

    fun detach(session: SchoolAuth, guestId: String, guestToken: String, fcmToken: String?): Long {
        val tokenField = if (fcmToken.isNullOrBlank()) "" else ",\"fcmToken\":${escapeJson(fcmToken)}"
        val (code, body) = fanotes("POST", "/detach", session, "{\"guestAccountId\":${escapeJson(guestId)},\"guestToken\":${escapeJson(guestToken)}$tokenField}")
        if (code !in 200..299) throw SchulnetzHttpException(code, errorMessage(body, code))
        return (parseJson(body) as? JsonValue.Obj)?.double("revision")?.toLong() ?: 0L
    }

    fun deleteGuest(session: SchoolAuth) {
        val (code, body) = fanotes("DELETE", "/guest", session, null)
        if (code !in 200..299 && code != 404) throw SchulnetzHttpException(code, errorMessage(body, code))
    }

    private fun token(baseUrl: String, form: String): SchulnetzTokens {
        val url = "${baseUrl.trimEnd('/')}/token.php"
        if (!schulnetzCallAllowed("POST", url, form)) {
            throw SchulnetzHttpException(400, "Diese Schulnetz-Anmeldung ist nicht erlaubt.")
        }
        val (status, body) = call(
            "POST",
            url,
            mapOf(
                "Accept" to "application/json",
                "Content-Type" to "application/x-www-form-urlencoded",
                "Referer" to SCHULNETZ_REFERER,
                "User-Agent" to SCHULNETZ_USER_AGENT,
            ),
            form,
        )
        val tokens = runCatching { parseTokenJson(body) }.getOrElse { SchulnetzTokens("", "", null, null) }
        if (status !in 200..299 || tokens.accessToken.isBlank()) {
            val reason = tokens.error?.takeIf { it.isNotBlank() && (tokens.accessToken.isBlank() || !it.contains(tokens.accessToken)) } ?: "http-$status"
            throw SchulnetzHttpException(status, "Schulnetz hat die Anmeldung abgelehnt ($reason).")
        }
        if (tokens.refreshToken.isBlank()) {
            throw SchulnetzHttpException(status, "Schulnetz hat kein Refresh-Token geliefert.")
        }
        return tokens
    }

    private fun fanotes(method: String, path: String, session: SchoolAuth, json: String?, client: OkHttpClient = http, gzip: Boolean = false, school: String = ""): Pair<Int, String> =
        call(
            method,
            "$SYNC_ORIGIN$SCHULNETZ_API_PATH$path",
            mapOf(
                "Authorization" to "Bearer ${session.token}",
                (if (session.guest) "X-Kanti-Guest" else "X-FaNotes-Account") to session.accountId,
                "Accept" to "application/json",
                "Accept-Language" to AppLanguage.acceptLanguage(),
                "Content-Type" to "application/json",
                // This app's own diff handles every timetable week; older apps get this week only.
                "X-Kanti-Timetable" to "weeks",
                // This app reads absence points and open reports; older apps get the rows their reader makes.
                "X-Kanti-Absences" to ch.fasrv.fanotes.schulnetz.ABSENCE_PARSER_VERSION.toString(),
                // This app shows the grade version history; older apps never see it.
                "X-Kanti-Grades" to "history",
            // A header holds visible ASCII only; an address with anything else is left out.
            ) + if (school.isNotEmpty() && school.all { it in '!'..'~' }) mapOf("X-Kanti-School" to school) else emptyMap(),
            json,
            client,
            gzip,
        )

    private fun call(method: String, url: String, headers: Map<String, String>, body: String?, client: OkHttpClient = http, gzip: Boolean = false): Pair<Int, String> {
        requireBackgroundThread(method, url)
        val media = if (headers["Content-Type"]?.contains("json") == true) "application/json" else "application/x-www-form-urlencoded"
        val compress = gzip && method != "GET" && body != null
        val requestBody = when {
            method == "GET" -> null
            body == null && method == "DELETE" -> ByteArray(0).toRequestBody(null)
            compress -> gzipBytes(body.orEmpty().encodeToByteArray()).toRequestBody(media.toMediaType())
            else -> (body ?: "").toRequestBody(media.toMediaType())
        }
        val builder = Request.Builder().url(url).method(method, requestBody)
        headers.forEach { (name, value) -> builder.header(name, value) }
        if (compress) builder.header("Content-Encoding", "gzip")
        val watch = DiagnosticTrace.enabled
        val started = if (watch) System.nanoTime() else 0L
        try {
            client.newCall(builder.build()).execute().use { response ->
                val result = response.code to (response.body?.string().orEmpty())
                if (watch) noteDiagnosticHttp(method, url, started, result.first)
                return result
            }
        } catch (error: java.io.IOException) {
            if (watch) noteDiagnosticHttp(method, url, started, 0)
            throw error
        }
    }

    /** Method and path only. Slow calls and failures are kept; bodies and tokens are not. */
    private fun noteDiagnosticHttp(method: String, url: String, startedNs: Long, status: Int) {
        val elapsed = ((System.nanoTime() - startedNs) / 1_000_000L).coerceAtLeast(0)
        if (status in 200..299 && elapsed < 500L) return
        DiagnosticTrace.record("network", diagnosticRequestName(method, url), elapsed, httpResultCategory(status))
    }

    private fun diagnosticRequestName(method: String, url: String): String {
        val bare = url.substringBefore('#').substringBefore('?')
        val scheme = bare.indexOf("://")
        val pathAt = if (scheme >= 0) bare.indexOf('/', scheme + 3) else bare.indexOf('/')
        val path = if (pathAt >= 0) bare.substring(pathAt) else "/"
        return "$method ${path.take(64).ifBlank { "/" }}"
    }

    private fun schoolHeaders(access: String, html: Boolean) = mapOf(
        "Accept" to if (html) "text/html" else "application/json",
        "Authorization" to "Bearer $access",
        "Referer" to SCHULNETZ_REFERER,
        "User-Agent" to SCHULNETZ_USER_AGENT,
    )

    private fun errorMessage(body: String, status: Int): String {
        val parsed = runCatching { (parseJson(body) as? JsonValue.Obj)?.string("error") }.getOrNull()
        return parsed?.takeIf { it.isNotBlank() && it.length < 240 } ?: "Anfrage fehlgeschlagen ($status)."
    }

    private fun storedAlertFlags(settings: JsonValue.Obj?): Map<String, Boolean> {
        if (settings == null) return emptyMap()
        return buildMap {
            for (name in ALERT_SETTING_NAMES) {
                val value = settings.bool(name) ?: continue
                put(name, value)
            }
        }
    }

    private fun parseStatus(body: String): SchulnetzLinkState {
        val obj = parseJson(body) as? JsonValue.Obj ?: return SchulnetzLinkState()
        val settings = obj.obj("settings")
        val push = obj.obj("push")
        return SchulnetzLinkState(
            linked = obj.bool("linked") == true,
            baseUrl = obj.string("baseUrl") ?: AKSA_SCHULNETZ_BASE,
            displayName = obj.string("displayName").orEmpty(),
            needsReauth = obj.bool("needsReauth") == true,
            lastPollAt = obj.string("lastPollAt").orEmpty(),
            lastError = obj.string("lastError").orEmpty(),
            revision = obj.double("revision")?.toLong() ?: 0L,
            topic = push?.string("topic").orEmpty(),
            pushServer = push?.string("server").orEmpty(),
            pushUrl = push?.string("url").orEmpty(),
            settings = notifySettingsFromStored(storedAlertFlags(settings)),
            mode = obj.string("mode").orEmpty(),
            settingsUpdatedAt = obj.string("settingsUpdatedAt").orEmpty(),
            webSessions = obj.double("webSessions")?.toInt() ?: 0,
            signInExpiresAt = obj.string("signInExpiresAt").orEmpty(),
            keepsGradeHistory = obj.bool("keepsGradeHistory") == true,
            lateDisconnect = obj.bool("lateDisconnect") == true,
        )
    }

    companion object {
        const val CLIENT_ID = SCHULNETZ_CLIENT_ID
        private val ALERT_SETTING_NAMES = listOf(
            "enabled", "grades", "gradeNew", "gradeChanged", "timetable", "lessonCancelled", "lessonChanged",
            "exams", "examNew", "examMoved", "examCancelled", "examRoom", "absences", "events",
            "appointmentNew", "messageNew", "deadlines", "guessGrades",
            "commute", "commuteDelay", "commuteCancelled", "commuteLessonEnd",
        )
    }
}

/** Gzip for request bodies the Kanti+ server accepts compressed. */
internal fun gzipBytes(raw: ByteArray): ByteArray {
    val out = java.io.ByteArrayOutputStream(raw.size / 4 + 64)
    java.util.zip.GZIPOutputStream(out).use { it.write(raw) }
    return out.toByteArray()
}
