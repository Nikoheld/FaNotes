package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.CalendarDocument
import ch.fasrv.fanotes.schulnetz.SchoolHomework
import org.junit.Assert.*
import org.junit.Test

class LegacyPresentationFixesTest {
    @Test fun `typed marks accept comma and point inside 1 to 6 only`() {
        assertEquals(4.5, parseMarkField("4,5")!!, 0.0)
        assertEquals(5.25, parseMarkField(" 5.25 ")!!, 0.0)
        for (bad in listOf("", "abc", "0.9", "6.1", "NaN", "Infinity", "-Infinity", "1e400")) assertNull(bad, parseMarkField(bad))
    }

    @Test fun `typed weights must be finite positive and bounded`() {
        assertEquals(0.5, parseWeightField("0,5")!!, 0.0)
        assertEquals(2.0, parseWeightField("2")!!, 0.0)
        for (bad in listOf("", "0", "-1", "NaN", "Infinity", "1e400", "1e308", "1000.5")) assertNull(bad, parseWeightField(bad))
    }

    @Test fun `school assignments sort by real date in any format with undated last`() {
        fun hw(id: String, due: String) = SchoolHomework(id, id, "", due, "c", "Math")
        val sorted = sortSchoolHomework(listOf(hw("none", ""), hw("dec", "05.12.2026"), hw("nov", "2026-11-30"), hw("jan", "03.01.2027"), hw("dec-b", "2026-12-05")))
        assertEquals(listOf("nov", "dec", "dec-b", "jan", "none"), sorted.map { it.id })
    }

    @Test fun `new events fall back to the personal calendar when none is left`() {
        assertEquals("personal", defaultCalendarId(CalendarDocument(emptyList(), emptyList())))
    }

    @Test fun `repeated list keys are made unique and the first keeps its name`() {
        val keys = listOf("a", "b", "a", "a").uniqueKeys { it }
        assertEquals(4, keys.toSet().size)
        assertEquals("a", keys[0])
        assertEquals("b", keys[1])
    }
}
