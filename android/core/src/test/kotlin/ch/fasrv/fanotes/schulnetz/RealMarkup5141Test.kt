package ch.fasrv.fanotes.schulnetz

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Parsers against the synthetic schulNetz 5.14.1 fixtures (`*-5141.html`). They rebuild the real markup
 * (tags, classes, column order, tooltips, date formats) with made-up values; fanotes-site/real-markup-5141.test.mjs
 * runs the server's parsers on the same files.
 */
class RealMarkup5141Test {
    private fun fixture(name: String): String = checkNotNull(javaClass.getResource("/schulnetz/$name")) { name }.readText()

    @Test
    fun terminlisteReadsTheRealColumns() {
        val read = readTerminliste(fixture("terminliste-5141.html"))
        assertNull(read.error)
        val events = read.value
        // The header and the filter row (inputs, "Suchtext" labels) are not appointments.
        assertEquals(5, events.size)
        val evening = events[0]
        assertEquals("Infoabend K26A", evening.text)
        assertEquals("2026-11-16T18:30:00", evening.start)
        assertEquals("2026-11-16T20:00:00", evening.end)
        // Ort comes before Beschreibung; the column after the title is the Bemerkung.
        assertEquals("A07", evening.room)
        assertEquals("Eingang Nord", evening.comment)
        // The id keeps the raw date cell, so rows stored before this read keep their id.
        assertEquals(stableId("term", "Mo, 16.11.2026", "Infoabend K26A"), evening.id)
        val week = events[1]
        assertEquals("2026-11-30", week.start)
        assertEquals("2026-12-04", week.end)
        assertEquals("", week.room)
        val holidays = events.single { it.text == "Weihnachtsferien" }
        assertEquals("2026-12-24", holidays.start)
        assertEquals("2027-01-10", holidays.end)
        assertEquals(LocalDate.of(2026, 12, 3), eventDate(events[3].start))
        assertEquals("07:45", schulnetzClock(events[3].start))
        assertTrue(events.none { it.text.contains("Suchtext") || it.text.contains("sortieren") })
    }

    @Test
    fun theOlderTerminlisteLayoutStillReadsItsRoom() {
        val events = readTerminliste(fixture("terminliste.html")).value
        assertEquals(25, events.size)
        assertEquals("A1", events.first().room)
        assertEquals("2026-06-01", events.first().start)
    }

    @Test
    fun bookedAbsencesReadPointsWithoutTheTooltipAndLessonsFromIt() {
        val read = readAbsenceStatement(fixture("absenzen-aksa-5141.html"))
        assertNull(read.error)
        val statement = read.value
        assertEquals(30.0, statement.quota)
        assertEquals(22.0, statement.remaining)
        val (single, multi, noPoints) = statement.absences
        assertEquals(3.0, single.points)
        assertEquals("08:00", single.hourFrom)
        assertEquals("09:30", single.hourTo)
        assertEquals("geo 2.3", single.subject)
        assertEquals("13:15", multi.hourFrom)
        assertEquals("11:15", multi.hourTo)
        assertEquals("mat 2.1, bio 2.1", multi.subject)
        // "07.10.2026" in the tooltip is not 7.1 points.
        assertNull(noPoints.points)
        assertEquals("Krankheit", noPoints.reason)
        assertFalse(statement.absences.any { it.reason.contains("folgende Lektionen") })
    }

    /** The same expectation as fanotes-site/absence-points.test.mjs, so phone and server ids and fields match. */
    @Test
    fun appAndServerReadTheSameRows() {
        val root = parseJson(fixture("absence-points-cases.json")) as JsonValue.Obj
        val expected = ((root.fields["fixtures"] as JsonValue.Obj).fields["absenzen-aksa-5141.html"] as JsonValue.Obj)
        val rows = (expected.fields["absences"] as JsonValue.Arr).items.map { it as JsonValue.Obj }
        val read = readAbsenceStatement(fixture("absenzen-aksa-5141.html")).value.absences
        assertEquals(rows.size, read.size)
        rows.zip(read).forEach { (want, got) ->
            fun text(key: String) = (want.fields[key] as JsonValue.Str).value
            assertEquals(text("id"), got.id)
            assertEquals(text("dateFrom"), got.dateFrom)
            assertEquals(text("dateTo"), got.dateTo)
            assertEquals(text("hourFrom"), got.hourFrom)
            assertEquals(text("hourTo"), got.hourTo)
            assertEquals(text("subject"), got.subject)
            assertEquals(text("reason"), got.reason)
            assertEquals((want.fields["points"] as? JsonValue.Num)?.value, got.points)
        }
    }

    @Test
    fun theStartPageGivesTheExcuseDeadlines() {
        val deadlines = parseStartExcuseDeadlines(fixture("start-5141.html"))
        assertEquals(
            listOf(ExcuseDeadline("06.11.2026", "06.11.2026", "19.11.2026"), ExcuseDeadline("18.11.2026", "19.11.2026", "04.12.2026")),
            deadlines,
        )
        assertTrue(parseStartExcuseDeadlines(fixture("absenzen-aksa-5141.html")).isEmpty())
        val absences = withExcuseDeadlines(readAbsenceStatement(fixture("absenzen-aksa-5141.html")).value.absences, deadlines)
        assertEquals(listOf("19.11.2026", "04.12.2026", ""), absences.map { it.excuseUntil })
        val excused = absences[0].copy(excused = true, excuseUntil = "")
        assertEquals("", withExcuseDeadlines(listOf(excused), deadlines).single().excuseUntil)
        // With the deadline the reminder two days before fires; without it, it never could.
        val reminders = excuseReminders(absences, LocalDate.of(2026, 11, 17))
        assertEquals(1, reminders.size)
        assertTrue(reminders.single().body.contains("geo 2.3"))
        assertTrue(excuseReminders(readAbsenceStatement(fixture("absenzen-aksa-5141.html")).value.absences, LocalDate.of(2026, 11, 17)).isEmpty())
    }

    @Test
    fun aTeacherNoteStaysWithItsTeacher() {
        assertEquals(
            TeacherAbsences(
                absent = listOf("Muster Ida", "Beispiel Udo (ab 10.15 Uhr: K26A Lektion im Zimmer B12)", "Fiktiv Nils"),
                excursion = listOf("Test Dora (Exkursion Jura)"),
            ),
            parseTeacherAbsences(fixture("start-5141.html")),
        )
    }

    @Test
    fun theStartPageTablesKeepTheirColumns() {
        val html = fixture("start-5141.html")
        val appointments = parseStartAppointments(html)
        assertEquals(listOf("Infoabend", "Projektwoche K26A"), appointments.map { it.text })
        assertEquals("A07", appointments[0].room)
        assertEquals("18:30", schulnetzClock(appointments[0].start))
        assertEquals("04.12.2026", appointments[1].end)
        val recent = parseStartRecentGrades(html)
        assertEquals(2, recent.size)
        assertEquals("DEU_K26A_Demo", recent[0].course)
        assertEquals("2026-10-27", recent[0].date)
        assertEquals(4.5, recent[0].mark)
        assertEquals("Funktionen 2 & 3", recent[1].title)
    }

    @Test
    fun theKontoauszugKeepsChfAmountsAndTheSaldo() {
        val html = fixture("kontoauszug-5141.html")
        val lines = parseKontoauszug(html)
        assertEquals(listOf("14.08.2026", "02.09.2026", "20.10.2026"), lines.map { it.date })
        assertEquals("-25.50 CHF", lines[1].amount)
        assertEquals(-25.5, parseChfAmount(lines[1].amount))
        assertEquals("-5.50 CHF", parseKontoSaldo(html))
        assertFalse(lines.any { it.label.contains("bestätigen") })
    }
}
