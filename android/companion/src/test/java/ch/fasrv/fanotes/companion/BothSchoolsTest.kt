package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.*
import java.io.File
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** An invented second school for the tests and pictures: a vocational school read from a TAM intranet. */
internal object SecondSchool {
    const val SLOT = "cbbbbbb02"
    val registry = ConnectionRegistry(listOf(
        SchoolConnection("aaaaaa01", SchoolProvider.SCHULNETZ, "Alte Kanti", "https://www.schulnetz-ag.ch/aksa", PRIMARY_SLOT, "2026-11-09T20:00:00Z"),
        SchoolConnection("bbbbbb02", SchoolProvider.TAM, "TBZ", "https://intranet.tam.ch/tbz", SLOT, "2026-12-01T20:00:00Z"),
    ), "aaaaaa01", together = true)

    fun lesson(id: String, day: String, start: String, end: String, name: String, course: String) =
        AgendaEvent("tam-tbz-$id", "${day}T$start:00", "${day}T$end:00", name, "", "H 204", listOf("K. Beispiel"), "tbz:$course", name, "", "0_stp", "", name)

    fun snapshot(): SchulnetzSnapshot {
        val stamp = "2026-12-15T08:10:00Z"
        val weeks = (-2L..5L).map { LocalDate.parse("2026-12-14").plusWeeks(it).toString() }
        fun mark(course: String, name: String, i: Int, title: String, date: String, mark: Double) =
            SchoolGrade("tbz-$course-$i", name, "tbz:$course", name, title, date, mark, 1.0, true, null, "")
        return SchulnetzSnapshot(
            revision = 2, fetchedAt = stamp,
            grades = listOf(mark("346", "Modul 346", 1, "Cloud", "2026-11-20", 5.5), mark("346", "Modul 346", 2, "Praxis", "2026-12-04", 5.0),
                mark("D", "Deutsch", 1, "Bericht", "2026-12-02", 3.5)),
            events = listOf(lesson("1", "2026-12-15", "16:00", "16:45", "Modul 346", "346"), lesson("2", "2026-12-15", "16:50", "17:35", "Deutsch", "D"), lesson("3", "2026-12-18", "16:00", "17:35", "Modul 346", "346")),
            absences = listOf(SchoolAbsence("tbz-a1", "2026-12-08", "2026-12-08", "16:00", "16:45", "Modul 346", "", false, false, "offen")),
            weekRead = weeks.associateWith { stamp }, weekFetched = weeks.associateWith { stamp }, weekSpanStart = weeks.first(), weekSpanEnd = "2027-02-07",
        )
    }

    /** Stores both connections as the app does; the first school's snapshot is the caller's. */
    fun install(app: Application, registry: ConnectionRegistry = this.registry) {
        app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit()
            .putString(CompanionGraph.CONNECTIONS_PREF, registry.toJson()).putString(CompanionGraph.ACTIVE_SLOT_PREF, registry.active!!.slot)
            .putBoolean("school-linked", true).putLong("tam-signed-in-at@$SLOT", 1L).commit()
        slotFile(app, SLOT, "schulnetz-snapshot.json").writeText(snapshot().toNormalizedJson())
    }
}

/** Two schools in one app: one timetable, one widget, and every change is written to the school it belongs to. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class BothSchoolsTest {
    private val app get() = ApplicationProvider.getApplicationContext<Application>()
    private val first = SchulnetzSnapshot(
        revision = 1, fetchedAt = "2026-12-15T08:31:00Z",
        grades = listOf(SchoolGrade("k1", "Deutsch", "D", "Deutsch", "Aufsatz", "2026-11-12", 5.0, 1.0, true, null, "")),
        events = listOf(AgendaEvent("k-1", "2026-12-15T07:45:00", "2026-12-15T08:30:00", "Deutsch", "", "104", listOf("A. Lehrperson"), "D", "Deutsch", "", "0_stp", "", "Deutsch")),
    )

    @Before fun install() {
        AppLanguage.install(app)
        slotFile(app, PRIMARY_SLOT, "schulnetz-snapshot.json").writeText(first.toNormalizedJson())
        SecondSchool.install(app)
    }

    private fun graph() = CompanionGraph(app).also { graph ->
        graph.commuteRequestsAllowed = false
        val until = System.currentTimeMillis() + 20_000
        while (!graph.snapshotReady.value && System.currentTimeMillis() < until) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
    }

    @Test fun theAppShowsBothSchoolsAndStoresEachOnItsOwn() {
        val graph = graph()
        assertEquals(setOf("Alte Kanti", "TBZ"), graph.snapshot.value.events.map { it.school }.toSet())
        assertTrue(graph.link.value.linked)
        assertEquals("Alte Kanti", graph.schoolOfCourse("D"))
        assertEquals("TBZ", graph.schoolOfCourse("tbz:D"))
        // Each connection's file still holds that school alone.
        assertEquals(first.toNormalizedJson(), slotFile(app, PRIMARY_SLOT, "schulnetz-snapshot.json").readText())
        assertFalse(slotFile(app, SecondSchool.SLOT, "schulnetz-snapshot.json").readText().contains("Aufsatz"))
    }

    @Test fun anEditReachesOnlyItsOwnSchool() {
        val graph = graph()
        val lesson = graph.snapshot.value.events.first { it.school == "TBZ" }
        graph.saveHiddenLessons(hideOnce(lesson, graph.hiddenLessons()))
        assertEquals(listOf(lesson.id), graph.sessionFor(SecondSchool.SLOT).hiddenLessons().map { it.eventId })
        assertTrue(graph.sessionFor(PRIMARY_SLOT).hiddenLessons().isEmpty())
        graph.saveGradeBook(graph.gradeBook().copy(own = listOf(OwnGrade("o1", "tbz:D", "Eigene", 5.0, 1.0, "2026-12-01"))))
        assertEquals(1, graph.sessionFor(SecondSchool.SLOT).gradeBook().own.size)
        assertTrue(graph.sessionFor(PRIMARY_SLOT).gradeBook().own.isEmpty())
    }

    @Test fun theWidgetShowsBothSchoolsUntilOneIsChosen() {
        val both = NextLessonWidget.loadData(app)
        assertEquals(4, both.snapshot!!.events.size)
        // The next draw does not merge again while nothing changed.
        assertTrue(both.snapshot === NextLessonWidget.loadData(app).snapshot)
        val graph = graph()
        graph.activateConnection("bbbbbb02")
        assertEquals(3, graph.snapshot.value.events.size)
        assertEquals(3, NextLessonWidget.loadData(app).snapshot!!.events.size)
        graph.showAllConnections()
        assertEquals(4, graph.snapshot.value.events.size)
        assertEquals(4, NextLessonWidget.loadData(app).snapshot!!.events.size)
        graph.activateConnection("aaaaaa01")
        assertEquals(listOf("k-1"), graph.snapshot.value.events.map { it.id })
    }

    @Test fun theSchoolThatAsksForASignInIsTheOneSignedIn() {
        val graph = graph()
        assertEquals("aaaaaa01", graph.sessionToSignIn().id)
        val second = graph.sessionFor(SecondSchool.SLOT)
        second.link.value = second.link.value.copy(needsReauth = true, lastError = "reauth")
        assertEquals("bbbbbb02", graph.sessionToSignIn().id)
        val shown = combinedLink(graph.current().link.value, graph.sessions().map { it.connection.label to it.link.value })
        assertTrue(shown.needsReauth)
        assertEquals("TBZ: reauth", shown.lastError)
    }

    @Test fun removingOneSchoolLeavesTheOtherAlone() {
        val rest = SecondSchool.registry.remove("bbbbbb02")
        assertFalse(rest.showsAll)
        assertEquals("aaaaaa01", rest.active?.id)
    }
}
