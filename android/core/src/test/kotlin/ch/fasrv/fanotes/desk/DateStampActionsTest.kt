package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.vault.formatNoteStamp
import ch.fasrv.fanotes.vault.stampToInsert
import java.time.LocalDate
import java.time.LocalTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class DateStampActionsTest {
    @Test
    fun dateStampOmitsTheClockUnlessAskedAndSpacesAgainstAWord() {
        val day = LocalDate.parse("2026-10-16")
        val clock = LocalTime.of(9, 5)
        assertEquals("2026-10-16", formatNoteStamp("YYYY-MM-DD", day))
        assertEquals("16.10.2026", formatNoteStamp("DD.MM.YYYY", day))
        assertEquals("2026-10-16 09:05", formatNoteStamp("YYYY-MM-DD", day, withTime = true, time = clock))
        assertEquals("16.10.2026 09:05", formatNoteStamp("DD.MM.YYYY", day, withTime = true, time = clock))
        val date = formatNoteStamp("YYYY-MM-DD", day)
        assertEquals(" $date", stampToInsert("Wort", date))
        assertEquals(date, stampToInsert("Wort\n", date))
        assertEquals(date, stampToInsert("", date))
    }

    @Test
    fun commandListOffersBothStampsAndNoDailyNote() {
        val commands = paletteCommands()
        val labels = commands.map { it.label }
        assertTrue("Datum einfügen" in labels)
        assertTrue("Datum und Uhrzeit einfügen" in labels)
        assertEquals("insert-date", commands.first { it.label == "Datum einfügen" }.id)
        assertEquals("insert-date-time", commands.first { it.label == "Datum und Uhrzeit einfügen" }.id)
        // The daily note was removed; the calendar stays.
        assertFalse(commands.any { it.id.startsWith("daily") || it.label.contains("Tagesnotiz") })
        assertTrue(commands.any { it.id == "calendar" })
        assertFalse(RIBBON_TOOLS.any { it.id == "daily" })
    }
}
