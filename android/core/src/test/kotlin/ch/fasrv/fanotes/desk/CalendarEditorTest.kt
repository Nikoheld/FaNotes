package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** An event changed by a sync while its editor is open: the editor writes what the user changed, nothing else. */
class CalendarEditorTest {
    private fun event(value: JsonValue?): CalendarEvent? = (value as? JsonValue.Obj)?.let {
        val calendars = """[{"id":"school","name":"Schule","color":"#3d8bfd","visible":true},{"id":"exams","name":"Prüfungen","color":"#e15b64","visible":true}]"""
        parseCalendarMarkdown("<!-- fanotes-calendar-v1\n{\"version\":1,\"calendars\":$calendars,\"events\":[${it.stringify()}]}\n-->\n").events.single()
    }

    @Test
    fun theSharedCasesGiveTheSameEventAsOnTheDesktop() {
        val cases = (parseJson(File("../../fanotes/scripts/fixtures/event-editor-cases.json").readText()) as JsonValue.Obj).array("cases")!!.items.map { it as JsonValue.Obj }
        assertTrue(cases.size >= 13, "${cases.size} cases")
        for (case in cases) {
            val saved = rebaseEditedEvent(event(case["opened"])!!, event(case["edited"])!!, event(case["current"]), case.bool("recurring") == true)
            assertEquals(event(case["expected"]), saved, "${case.string("id")}: ${case.string("title")}")
        }
    }

    private val weekly = CalendarEvent("w", "school", "Chor", "2026-12-10T09:00", "2026-12-10T10:00", allDay = false, recurrence = "weekly", extra = mapOf("color" to "\"red\""))
    private fun document(vararg events: CalendarEvent) = emptyCalendar().let { it.copy(events = events.map { event -> event.copy(calendarId = it.calendars.first().id) }) }

    /** The first day is saved as the series, so a time moved there meanwhile must not go back to the old one. */
    @Test
    fun aRenameOnTheFirstDayLeavesTheNewerTimeOfTheSeries() {
        val now = document(weekly.copy(start = "2026-12-10T11:00", end = "2026-12-10T12:00", exceptionDates = listOf("2026-12-24"), extra = mapOf("color" to "\"blue\"")))
        val opened = document(weekly).events.single()
        val saved = saveEditedOccurrence(now, "w@2026-12-10", opened, opened.copy(title = "Probe")).events.single()
        assertEquals(now.events.single().copy(title = "Probe"), saved)
    }

    /** A later repeat becomes an event of its own at the time the editor showed; the series keeps what is new in it. */
    @Test
    fun aRenamedLaterRepeatKeepsTheDaysSkippedElsewhere() {
        val now = document(weekly.copy(notes = "Noten mitnehmen", exceptionDates = listOf("2026-12-24")))
        val opened = document(weekly).events.single().copy(start = "2026-12-17T09:00", end = "2026-12-17T10:00")
        val (series, own) = saveEditedOccurrence(now, "w@2026-12-17", opened, opened.copy(title = "Probe"), newId = "own").events
        assertEquals(listOf("2026-12-24", "2026-12-17"), series.exceptionDates)
        assertEquals("Chor", series.title)
        assertEquals(listOf("Probe", "Noten mitnehmen", "2026-12-17T09:00", "none"), listOf(own.title, own.notes, own.start, own.recurrence))
    }

    /** As on the desktop: what the user saves after another device deleted the event is there again. */
    @Test
    fun anEventDeletedMeanwhileIsWrittenAsEdited() {
        val opened = document(weekly.copy(recurrence = "none")).events.single()
        assertEquals(listOf("Probe"), saveEditedOccurrence(document(), "w@2026-12-10", opened, opened.copy(title = "Probe")).events.map { it.title })
    }
}
