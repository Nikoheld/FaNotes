package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.schulnetz.WebSession
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.robolectric.Shadows.shadowOf

internal const val SCHOOL_A = "https://aaaa.schulnetz.ch"
internal const val SCHOOL_B = "https://bbbb.schulnetz.ch"

/** Invented lists, one entry or more in each, as the app and the website write them. */
internal val PUT_AWAY_LISTS = mapOf(
    CompanionGraph.HYPOTHETICAL_PATH to """{"version":1,"grades":[{"id":"g1","courseId":"D","title":"Test","mark":5,"weight":1}]}""",
    CompanionGraph.GRADE_BOOK_PATH to """{"version":1,"own":[{"id":"o1","courseId":"D","title":"Own","mark":4.5,"weight":1,"date":"2026-12-01"}],""" +
        """"collective":[{"id":"c1","courseId":"D","title":"Oral","weight":1,"parts":[]}],"adjustments":[{"targetId":"t1","weight":2}],"archived":["x1"]}""",
    CompanionGraph.HIDDEN_PATH to """{"items":[{"id":"h1","scope":"series","courseId":"k-9","date":"","title":"Fach","day":2,"start":"07:45"}]}""",
    CompanionGraph.PLANNED_PATH to """{"items":[{"id":"p1","date":"2026-12-22","start":"07:45","end":"08:30","title":"Fach","courseId":"k-9","createdAt":1}]}""",
    CompanionGraph.COLORS_PATH to """{"D":"#112233"}""",
)

internal val ALL_ENTRIES = setOf(
    "hypothetical.json/grades/g1", "grade-book.json/own/o1", "grade-book.json/collective/c1", "grade-book.json/adjustments/t1",
    "grade-book.json/archived/x1", "hidden-lessons.json/items/h1", "planned-absences.json/items/p1",
)

/** The real graph in front of a made-up school server, and what both test classes do with it. */
internal class PutAwayPhone : AutoCloseable {
    val app: Application = ApplicationProvider.getApplicationContext()
    private val apps = OpenedApps()

    /** The school the server says it reads for this account, as the last sign-in sent to it left it; null: none. */
    @Volatile var serverSchool: String? = null
    /** Every request the school server got, as "METHOD /last-part". */
    val requests = java.util.concurrent.CopyOnWriteArrayList<String>()
    /** Runs while a request is under way, before the server has done anything with it. */
    @Volatile var meanwhile: ((String) -> Unit)? = null
    /** While true the server says nothing to anyone asking for the status, until that one gives up. */
    @Volatile var statusHangs = false

    private val school = Interceptor { chain ->
        val request = chain.request()
        val path = request.url.encodedPath
        val asked = "${request.method} /${path.substringAfterLast('/')}"
        requests += asked
        meanwhile?.invoke(asked)
        if (statusHangs && asked == "GET /status") {
            val until = System.currentTimeMillis() + 30_000
            while (!chain.call().isCanceled() && System.currentTimeMillis() < until) Thread.sleep(20)
            if (chain.call().isCanceled()) throw java.io.IOException("made up: given up")
        }
        if (asked == "PUT /link") {
            val sent = okio.Buffer().also { request.body!!.writeTo(it) }.readUtf8()
            serverSchool = org.json.JSONObject(sent).optString("baseUrl").ifEmpty { serverSchool }
        }
        val read = serverSchool
        val text = when {
            request.method == "POST" && path.endsWith("/guest") -> """{"accountId":"${"f".repeat(32)}","token":"${"g".repeat(43)}"}"""
            read != null && (path.endsWith("/status") || path.endsWith("/link")) -> """{"linked":true,"mode":"web","baseUrl":"$read"}"""
            else -> "{}"
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("x").body(text.toResponseBody("application/json".toMediaType())).build()
    }

    init {
        AppLanguage.install(app)
        AppLanguage.choose("en")
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
    }

    /** The app opening, also again after it was closed or killed. */
    fun start(prepare: (CompanionGraph) -> Unit = {}): CompanionGraph {
        val graph = CompanionGraph(app, SchulnetzClient(OkHttpClient.Builder().addInterceptor(school).build()).apply { onMainThread = { false } })
        apps.add(graph)
        graph.commuteRequestsAllowed = false
        prepare(graph)
        waitFor("the snapshot") { graph.snapshotReady.value }
        await { graph.boot() }
        return graph
    }

    /** The screens of [graph], closed with everything else. */
    fun screens(graph: CompanionGraph): CompanionModel = apps.add(CompanionModel(graph)).also { shadowOf(Looper.getMainLooper()).idle() }

    /** Closes the app, as when it is left or killed. */
    override fun close() = apps.release()

    fun waitFor(what: String, condition: () -> Boolean) {
        val until = System.currentTimeMillis() + 90_000
        while (!condition()) {
            check(System.currentTimeMillis() < until) { "did not happen: $what" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
        shadowOf(Looper.getMainLooper()).idle()
    }

    fun <T> await(work: suspend () -> T): T {
        var result: Result<T>? = null
        val worker = Thread { result = runCatching { kotlinx.coroutines.runBlocking { work() } } }
        worker.start()
        waitFor("the work to finish") { !worker.isAlive }
        return result!!.getOrThrow()
    }

    /** The user signs in at [address], on the screen that does it; [session] is the first connection unless another is added. */
    fun signInAtSchool(graph: CompanionGraph, address: String, session: CompanionGraph.SchoolSession = graph.current()) {
        val scope = CoroutineScope(Dispatchers.Unconfined)
        val screen = scope.launch { graph.loginRequests.collect { graph.finishVisibleLogin(WebSession(address, "p", "1", "2")) } }
        try {
            await { session.runVisibleLogin("test", address) }
        } finally {
            screen.cancel()
        }
        shadowOf(Looper.getMainLooper()).idle()
    }
}

internal fun CompanionGraph.writeLists(lists: Map<String, String> = PUT_AWAY_LISTS) = lists.forEach { (path, text) -> vault.write(path, text.encodeToByteArray()) }

/** Every list file as it is on the phone, byte for byte. */
internal fun CompanionGraph.listTexts(): Map<String, String?> = PUT_AWAY_LISTS.keys.associateWith { vault.read(it)?.decodeToString() }

internal fun CompanionGraph.entries(): Set<String> = listEntries(vault).keys

internal fun CompanionGraph.question(): Pair<String, String>? {
    updateListsQuestion()
    return listsQuestion.value
}
