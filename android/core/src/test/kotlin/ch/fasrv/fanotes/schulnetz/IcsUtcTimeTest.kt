package ch.fasrv.fanotes.schulnetz

import kotlin.test.Test
import kotlin.test.assertEquals

class IcsUtcTimeTest {
    private fun start(value: String): String =
        parseIcs("BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:u-utc\nDTSTART:$value\nDTEND:$value\nSUMMARY:Physik\nEND:VEVENT\nEND:VCALENDAR").single().start

    @Test
    fun utcAndOffsetTimesBecomeZurichWallClock() {
        assertEquals("2026-11-16T08:00:00", start("20261116T070000Z"))
        assertEquals("2026-07-15T09:00:00", start("20260715T070000Z"))
        assertEquals("2026-11-17T00:30:00", start("20261116T233000Z"))
        assertEquals("2026-11-16T08:00:00", start("20261116T070000+0000"))
        assertEquals("2026-11-16T08:00:00", start("20261116T080000+0100"))
    }

    @Test
    fun floatingTimesStayAsWritten() {
        assertEquals("2026-11-16T08:00:00", start("20261116T080000"))
    }
}
