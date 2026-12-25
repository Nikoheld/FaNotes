package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.vault.CALENDAR_NAME_TAKEN
import ch.fasrv.fanotes.vault.newPdfFanote
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** A PDF stored as `Kalender.fanote`: the first event moves it aside, and when that cannot be, nothing is saved. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class ListNameTest {
    private val fixture = ReaderFixture()
    private val pdf = newPdfFanote("Kalender", "%PDF-1.4\n%%EOF\n".encodeToByteArray(), FanoteGenerator("FaNotes", "2026.12.3", "linux"), "2026-12-01T08:00:00.000Z")
    private val event = CalendarEvent("e1", "school", "Exam", "2026-12-28", "2026-12-28", allDay = true)

    /** The message is read in English, whichever test ran before. */
    @Before
    fun english() {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        AppLanguage.choose("en")
    }

    private fun names() = fixture.vault.list()!!.filter { it.startsWith("Kalender") }.sorted()

    @Test
    fun theFirstEventMovesThePdfAside() {
        fixture.writeBytes("Kalender.fanote", pdf)
        val graph = fixture.model().graph
        assertEquals(0, graph.calendar().events.size)
        assertArrayEquals(pdf, File(fixture.vault, "Kalender.fanote").readBytes())
        graph.saveCalendarEvent(event)
        assertEquals(listOf("Exam"), graph.calendar().events.map { it.title })
        assertArrayEquals(pdf, File(fixture.vault, "Kalender (PDF).fanote").readBytes())
        assertEquals(2, names().size)
    }

    @Test
    fun whileThePdfIsOpenNothingIsSavedAndTheMessageSaysWhy() {
        fixture.writeBytes("Kalender.fanote", pdf)
        val graph = fixture.model().graph
        graph.busy.set("editor", setOf("Kalender.fanote"))
        val error = assertThrows(IllegalStateException::class.java) { graph.saveCalendarEvent(event) }
        assertEquals(CALENDAR_NAME_TAKEN, error.message)
        assertEquals("Another note is called “Kalender”. Rename it, then the entry can be saved.", shownText(error.message))
        assertEquals(listOf("Kalender.fanote"), names())
        assertArrayEquals(pdf, File(fixture.vault, "Kalender.fanote").readBytes())
    }
}
