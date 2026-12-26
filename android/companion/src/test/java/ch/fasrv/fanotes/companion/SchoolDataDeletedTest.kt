package ch.fasrv.fanotes.companion

import android.app.Application
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.schulnetz.*
import java.io.File
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** "Delete my Kanti+ data" leaves nothing of the school on the phone. Invented data, no server. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class SchoolDataDeletedTest {
    private val app: Application get() = ApplicationProvider.getApplicationContext()
    private val apps = OpenedApps()
    private val server = SchulnetzClient(OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        val text = if (request.method == "POST" && request.url.encodedPath.endsWith("/guest")) """{"accountId":"${"f".repeat(32)}","token":"${"g".repeat(43)}"}""" else "{}"
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("x").body(text.toResponseBody("application/json".toMediaType())).build()
    }.build()).apply { onMainThread = { false } }

    private val school = "https://www.schulnetz-ag.ch/nksa"
    private val prefs get() = app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)

    @Before fun install() {
        AppLanguage.install(app)
        AppLanguage.choose("en")
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
    }

    @After fun stop() = apps.release()

    private fun waitFor(what: String, condition: () -> Boolean) {
        val until = System.currentTimeMillis() + 30_000
        while (!condition()) {
            check(System.currentTimeMillis() < until) { "did not happen: $what" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun <T> await(work: suspend () -> T): T {
        var result: Result<T>? = null
        val worker = Thread { result = runCatching { runBlocking { work() } } }
        worker.start()
        waitFor("the work to finish") { !worker.isAlive }
        return result!!.getOrThrow()
    }

    /** A phone with one school, and everything of it that stays on a phone. */
    private fun used(hidesMarks: Boolean): CompanionGraph {
        val graph = CompanionGraph(app, server)
        graph.commuteRequestsAllowed = false
        waitFor("the school") { graph.snapshotReady.value }
        val session = graph.beginConnection(SchoolProvider.SCHULNETZ, school)
        session.snapshot.value = SchulnetzSnapshot(revision = 1, fetchedAt = "2026-12-15T08:31:00Z")
        graph.registerConnection(session)
        shadowOf(Looper.getMainLooper()).idle()
        session.saveHypothetical(listOf(HypotheticalGrade("w", "D", "Invented what-if", 3.0, 1.0)))
        session.setNotifySettings(session.notifySettings().copy(guessGrades = hidesMarks, gradeNew = false))
        prefs.edit()
            .putString("schulnetz-base", school)
            .putString(CompanionGraph.CHANGE_HISTORY_PREF, serializeChangeHistory(listOf(SchulnetzChange("grade:a:1", "grade", "Invented mark", "D · 5.0"))))
            .putStringSet(CompanionGraph.UNREVEALED_PREF, setOf("invented-hidden-mark"))
            .putString(CompanionGraph.FORBIDDEN_PAGES_PREF, "invented")
            .putString(CompanionGraph.PAGE_REFUSALS_PREF, "invented")
            .putBoolean(CompanionGraph.KEEPS_HISTORY_PREF, true)
            .putLong(CompanionGraph.OWN_READ_PREF, 1L)
            .putLong(CompanionGraph.SERVER_FETCHED_PREF, 1L)
            .putString("fcm-sent-key", "invented")
            .commit()
        slotFile(app, PRIMARY_SLOT, "connection-secrets.bin").writeText("a saved school password and session")
        slotFile(app, PRIMARY_SLOT, "schulnetz-debug.html").writeText("<p>a school page</p>")
        graph.schulnetzLog.rememberPage("grades", "https://example.test/grades", "<p>invented marks</p>")
        waitFor("the saved page") { graph.schulnetzLog.captureFiles().isNotEmpty() }
        val shared = File(app.cacheDir, "share").apply { mkdirs() }
        for (name in listOf("schulnetz-logs.zip", "schulnetz-seite.html", "kanti-diagnose.txt", "Invented note.pdf")) File(shared, name).writeText("x")
        File(app.cacheDir, "class-timetables").apply { mkdirs() }.resolve("room-occupancy.json").writeText("{}")
        val notices = app.getSystemService(NotificationManager::class.java)
        listOf("schulnetz-grade", "other").forEachIndexed { index, channel ->
            notices.createNotificationChannel(NotificationChannel(channel, channel, NotificationManager.IMPORTANCE_DEFAULT))
            notices.notify(index + 1, Notification.Builder(app, channel).setSmallIcon(R.drawable.ic_stat).setContentTitle("Invented").build())
        }
        return graph
    }

    @Test fun nothingOfTheSchoolStaysOnThePhone() {
        val graph = used(hidesMarks = false)
        await { graph.deleteKantiData() }
        val session = graph.current()
        assertEquals(emptyList<SchulnetzChange>(), session.changeHistory())
        assertEquals(emptySet<String>(), session.unrevealedGradeIds())
        assertTrue("alert settings as on a new install", session.notifySettings().gradeNew && !session.notifySettings().guessGrades)
        val left = listOf(CompanionGraph.FORBIDDEN_PAGES_PREF, CompanionGraph.PAGE_REFUSALS_PREF, CompanionGraph.KEEPS_HISTORY_PREF,
            CompanionGraph.OWN_READ_PREF, CompanionGraph.SERVER_FETCHED_PREF, "fcm-sent-key").filter { prefs.contains(it) }
        assertEquals(emptyList<String>(), left)
        assertFalse("the saved password and session", slotFile(app, PRIMARY_SLOT, "connection-secrets.bin").exists())
        assertFalse(slotFile(app, PRIMARY_SLOT, "schulnetz-debug.html").exists())
        waitFor("the saved pages to go") { graph.schulnetzLog.captureFiles().isEmpty() }
        assertEquals(listOf("Invented note.pdf"), File(app.cacheDir, "share").list()!!.toList())
        assertFalse(File(app.cacheDir, "class-timetables").exists())
        assertEquals(listOf("other"), app.getSystemService(NotificationManager::class.java).activeNotifications.map { it.notification.channelId })
        // What stays on purpose: the school's address for the next connection, and the user's own lists.
        assertEquals(school, prefs.getString("schulnetz-base", null))
        assertEquals(listOf("Invented what-if"), session.hypothetical().map { it.title })
    }

    @Test fun hiddenMarksStayHidden() {
        val graph = used(hidesMarks = true)
        await { graph.deleteKantiData() }
        assertTrue(graph.current().notifySettings().guessGrades)
        assertTrue("the other alert settings are new", graph.current().notifySettings().gradeNew)
    }
}
