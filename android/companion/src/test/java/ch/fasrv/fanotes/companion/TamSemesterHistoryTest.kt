package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.os.Looper
import ch.fasrv.fanotes.schulnetz.ConnectionRegistry
import ch.fasrv.fanotes.schulnetz.SchoolProvider
import ch.fasrv.fanotes.schulnetz.TamSetup
import ch.fasrv.fanotes.schulnetz.parseTamSetup
import ch.fasrv.fanotes.schulnetz.toJson
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.time.Instant

/** A semester change at a TAM school, through the whole on-phone read, with an invented intranet. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class TamSemesterHistoryTest {
    private val app: Context get() = RuntimeEnvironment.getApplication()
    private fun prefs() = app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)

    private fun fixture(name: String): String =
        listOf("../core/src/test/resources/tam/$name", "android/core/src/test/resources/tam/$name")
            .map(::File).firstOrNull { it.isFile }?.readText() ?: error("fixture $name")

    /** (title, day, mark) of the one course. */
    @Volatile private var listed = listOf<Triple<String, String, String>>()

    private val intranet = TamTransport { request ->
        val path = java.net.URI(request.url).path.removePrefix("/bmz").removePrefix("/default")
        val body = when (path) {
            "/calendar/index" -> fixture("setup-bmz.html")
            "/gradebook/ajax-get-periods" -> fixture("periods.json")
            "/gradebook/ajax-get-courses-for-period" -> """{"status":1,"data":[{"courseId":"1234567","courseName":"Kurs (K1a)","courseShort":"K"}]}"""
            "/gradebook/ajax-list-get-grades" -> """{"status":1,"data":[${listed.joinToString(",") { (title, day, mark) -> """{"title":"$title","date":"$day 00:00:00","gradeWeight":"1","value":"$mark","isGradeStroked":"0"}""" }}]}"""
            "/list/index/list/102" -> fixture("absences-empty.html")
            "/index/all-appointments" -> ""
            else -> """{"status":1,"data":[]}"""
        }
        TamResponse(200, body, request.url)
    }

    private fun await(work: suspend () -> Unit) {
        var failure: Throwable? = null
        val worker = Thread { runCatching { kotlinx.coroutines.runBlocking { work() } }.onFailure { failure = it } }
        worker.start()
        val until = System.currentTimeMillis() + 60_000
        while (worker.isAlive) {
            check(System.currentTimeMillis() < until) { "timed out" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
        failure?.let { throw it }
    }

    /** The next read sees a stored set-up of an earlier semester. */
    private fun newSemester() {
        val stored: TamSetup = parseTamSetup(prefs().getString(CompanionGraph.TAM_SETUP_PREF, null))!!
        prefs().edit().putString(CompanionGraph.TAM_SETUP_PREF, stored.copy(periodId = "84", readAt = Instant.EPOCH.toString()).toJson()).commit()
    }

    @Test fun aNewSemesterKeepsTheChangedAndDeletedGradesAndCallsNothingElseDeleted() {
        AppLanguage.install(app)
        AppLanguage.choose("en")
        androidx.work.testing.WorkManagerTestInitHelper.initializeTestWorkManager(app)
        val (planned, connection) = ConnectionRegistry().add(SchoolProvider.TAM, "", "https://intranet.tam.ch/bmz", "c".repeat(24), "2026-11-01T08:00:00Z")
        prefs().edit().putString("school-connections", planned.listed(connection).toJson())
            .putString("schulnetz-base", "https://intranet.tam.ch/bmz").commit()
        val graph = CompanionGraph(app)
        graph.commuteRequestsAllowed = false
        graph.tamTransport = { intranet }
        await { graph.boot() }
        fun read() = await { graph.current().refreshSchulnetz("test") }
        fun history() = graph.current().snapshot.value.gradeHistory
            .map { "${it.title} ${it.versions.joinToString(">") { version -> version.mark.toString() }}${if (it.removedAt != null) " deleted" else ""}" }.sorted()

        listed = listOf(Triple("Changed", "2026-09-07", "4"), Triple("Deleted", "2026-09-14", "3"), Triple("Plain", "2026-09-21", "5"), Triple("Other", "2026-09-28", "6"))
        read()
        listed = listOf(Triple("Changed", "2026-09-07", "4.5"), Triple("Plain", "2026-09-21", "5"), Triple("Other", "2026-09-28", "6"))
        read()
        assertEquals(listOf("Changed 4.0>4.5", "Deleted 3.0 deleted", "Other 6.0", "Plain 5.0"), history())

        newSemester()
        listed = listOf(Triple("New", "2027-02-20", "5.5"))
        read()
        assertEquals(listOf("Changed 4.0>4.5", "Deleted 3.0 deleted", "New 5.5"), history())
        read()
        assertEquals(listOf("Changed 4.0>4.5", "Deleted 3.0 deleted", "New 5.5"), history())
    }
}
