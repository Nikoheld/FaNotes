package ch.fasrv.fanotes.schulnetz

import java.time.LocalDate
import java.time.LocalDateTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class MensaTest {
    private val body = """{"fetchedAt":"2026-11-10T07:00:00.000Z","stale":false,"day":null,"days":[
        {"date":"2026-11-10","weekday":"Di","closed":false,"note":"","menus":[
          {"name":"Pouletgeschnetzeltes ( CH )","description":"Teigwaren","label":"Daily","price":13.5,"studentPrice":10.5},
          {"name":"Risotto","description":"","label":"Vegi","price":12.5,"studentPrice":null},{"name":""}]},
        {"date":"2026-11-13","weekday":"Fr","closed":true,"note":"Ferien","menus":[]},
        {"date":"bad"}, 7]}"""

    @Test
    fun parsesTheServerBodyAndSkipsOddParts() {
        val feed = assertNotNull(parseMensaFeed(body))
        assertEquals(2, feed.days.size)
        val menus = feed.days[0].menus
        assertEquals(2, menus.size)
        assertEquals(MensaMenu("Pouletgeschnetzeltes ( CH )", "Teigwaren", "Daily", 13.5, 10.5), menus[0])
        assertNull(menus[1].studentPrice)
        assertTrue(feed.days[1].closed)
        assertEquals("Ferien", feed.days[1].note)
        assertFalse(feed.stale)
    }

    @Test
    fun garbageIsNotAFeed() {
        assertNull(parseMensaFeed("nope"))
        assertNull(parseMensaFeed("""{"days":"x"}"""))
        assertEquals(0, parseMensaFeed("""{"days":[]}""")!!.days.size)
    }

    @Test
    fun picksTodayThenTheNextSchoolDay() {
        val days = parseMensaFeed(body)!!.days + MensaDay(LocalDate.parse("2026-11-16"), false, "", emptyList())
        assertEquals("2026-11-10", pickMensaDay(days, LocalDateTime.parse("2026-11-10T09:00"))?.date.toString())
        assertNull(pickMensaDay(days, LocalDateTime.parse("2026-11-10T15:00")))
        assertEquals("2026-11-16", pickMensaDay(days, LocalDateTime.parse("2026-11-13T15:00"))?.date.toString())
        assertEquals("2026-11-16", pickMensaDay(days, LocalDateTime.parse("2026-11-15T10:00"))?.date.toString())
    }

    @Test
    fun priceFormattingAndRefreshWindow() {
        assertEquals("10.50", mensaPrice(10.5))
    }

    private val zone = SCHOOL_ZONE
    private fun ms(local: String) = LocalDateTime.parse(local).atZone(zone).toInstant().toEpochMilli()
    private val fullWeeks = listOf("2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20")
    private fun feed(vararg dates: String) = MensaFeed("2026-11-10T08:00:00Z", false, dates.map { day(it) })
    private val full get() = feed(*fullWeeks.toTypedArray())
    private fun due(feed: MensaFeed?, fetched: String?, now: String, attempt: String? = null, failures: Int = 0) =
        mensaRefreshDue(feed, fetched?.let(::ms) ?: 0, (attempt ?: fetched)?.let(::ms) ?: 0, failures, ms(now))

    @Test
    fun neverFetchedIsDue() {
        assertTrue(due(null, null, "2026-11-10T08:00"))
        assertTrue(due(full, null, "2026-11-10T08:00"))
    }

    @Test
    fun ageRulesFollowSchoolHours() {
        // Tuesday morning: 3 hours.
        assertFalse(due(full, "2026-11-10T07:00", "2026-11-10T09:59"))
        assertTrue(due(full, "2026-11-10T06:30", "2026-11-10T09:45"))
        // Outside 06-15 and on weekends: 12 hours.
        assertFalse(due(full, "2026-11-10T16:00", "2026-11-10T23:00"))
        assertTrue(due(full, "2026-11-10T16:00", "2026-11-11T04:30"))
        assertFalse(due(full, "2026-11-14T08:00", "2026-11-14T18:00"))
        assertTrue(due(full, "2026-11-14T08:00", "2026-11-14T20:30"))
    }

    @Test
    fun missingTargetDayRetriesAfterTenMinutes() {
        val noTuesday = feed("2026-11-09", "2026-11-11", "2026-11-12", "2026-11-13")
        assertFalse(due(noTuesday, "2026-11-10T08:00", "2026-11-10T08:05"))
        assertTrue(due(noTuesday, "2026-11-10T08:00", "2026-11-10T08:11"))
        // A try just now holds it back again, even though the feed is fresh by age.
        assertFalse(due(noTuesday, "2026-11-10T08:00", "2026-11-10T08:20", attempt = "2026-11-10T08:15"))
    }

    @Test
    fun targetDayMovesAt1400AndOnWeekends() {
        val thisWeekOnly = feed("2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13")
        // Wednesday 13:00 aims at Wednesday: complete. At 14:00 it aims at Thursday: still complete.
        assertFalse(due(thisWeekOnly, "2026-11-11T12:30", "2026-11-11T13:00"))
        assertFalse(due(thisWeekOnly, "2026-11-11T12:30", "2026-11-11T14:30"))
        // Friday after 14:00 and the weekend aim at next Monday, which this feed lacks.
        assertTrue(due(thisWeekOnly, "2026-11-13T10:00", "2026-11-13T14:30"))
        assertTrue(due(thisWeekOnly, "2026-11-13T10:00", "2026-11-14T11:00"))
        assertFalse(due(thisWeekOnly, "2026-11-14T10:55", "2026-11-14T11:00"))
        assertEquals(java.time.LocalDate.parse("2026-11-16"), mensaTargetDate(LocalDateTime.parse("2026-11-15T10:00")))
    }

    @Test
    fun missingLaterDayOfTheWeekCounts() {
        val noThursday = feed("2026-11-09", "2026-11-10", "2026-11-11", "2026-11-13")
        assertTrue(mensaFeedIncomplete(noThursday, LocalDateTime.parse("2026-11-10T09:00")))
        // After Thursday has passed the gap is no longer missed.
        assertFalse(mensaFeedIncomplete(noThursday, LocalDateTime.parse("2026-11-13T09:00")))
        assertFalse(mensaFeedIncomplete(full, LocalDateTime.parse("2026-11-10T09:00")))
    }

    @Test
    fun failureBackoffIsBoundedAndNeverBelowAMinute() {
        assertEquals(listOf(0L, 1L, 2L, 5L, 10L, 10L), (0..5).map { mensaRetryDelayMillis(it) / 60_000 })
        // Nothing cached and the first try failed: wait 1 minute, then 2, then 5, then 10.
        assertFalse(due(null, null, "2026-11-10T08:00:30", attempt = "2026-11-10T08:00", failures = 1))
        assertTrue(due(null, null, "2026-11-10T08:01:01", attempt = "2026-11-10T08:00", failures = 1))
        assertFalse(due(null, null, "2026-11-10T08:01:30", attempt = "2026-11-10T08:00", failures = 2))
        assertTrue(due(null, null, "2026-11-10T08:02:01", attempt = "2026-11-10T08:00", failures = 2))
        assertFalse(due(null, null, "2026-11-10T08:04:30", attempt = "2026-11-10T08:00", failures = 3))
        assertTrue(due(null, null, "2026-11-10T08:05:01", attempt = "2026-11-10T08:00", failures = 3))
        assertFalse(due(null, null, "2026-11-10T08:09:30", attempt = "2026-11-10T08:00", failures = 9))
        assertTrue(due(null, null, "2026-11-10T08:10:01", attempt = "2026-11-10T08:00", failures = 9))
        // A stale cache that failed to refresh backs off the same way.
        assertFalse(due(full, "2026-11-10T04:00", "2026-11-10T08:00:30", attempt = "2026-11-10T08:00", failures = 1))
        assertTrue(due(full, "2026-11-10T04:00", "2026-11-10T08:01:01", attempt = "2026-11-10T08:00", failures = 1))
    }

    private fun day(date: String, closed: Boolean = false) = MensaDay(LocalDate.parse(date), closed, "", if (closed) emptyList() else listOf(MensaMenu("Dish", "", "Daily", 10.0, 8.0)))
    private val twoWeeks = listOf("2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20").map { day(it) }

    @Test
    fun weekSlotsCoverBothWeeksAndMarkNextWeek() {
        val slots = mensaWeekSlots(twoWeeks, LocalDate.parse("2026-11-11"))
        assertEquals(10, slots.size)
        assertEquals(LocalDate.parse("2026-11-09"), slots.first().date)
        assertEquals(5, slots.count { it.nextWeek })
        assertTrue(slots.all { it.day != null })
    }

    @Test
    fun missingNextWeekIsLeftOutAndMissingDaysStayAsEmptySlots() {
        val slots = mensaWeekSlots(listOf(day("2026-11-09"), day("2026-11-11")), LocalDate.parse("2026-11-11"))
        assertEquals(5, slots.size)
        assertTrue(slots.none { it.nextWeek })
        assertNull(slots[1].day)
        assertNotNull(slots[2].day)
    }

    @Test
    fun weekendKeepsTheFinishedWeekAndOldWeeksAreIgnored() {
        val slots = mensaWeekSlots(listOf(day("2026-11-02")) + twoWeeks, LocalDate.parse("2026-11-14"))
        assertEquals(LocalDate.parse("2026-11-09"), slots.first().date)
        assertEquals(10, slots.size)
    }

    @Test
    fun preselectsTodayOnAWeekdayMorning() {
        val slots = mensaWeekSlots(twoWeeks, LocalDate.parse("2026-11-11"))
        assertEquals(LocalDate.parse("2026-11-11"), mensaPreselectedDate(slots, LocalDateTime.parse("2026-11-11T09:30:00")))
    }

    @Test
    fun preselectsTheNextSchoolDayAfterServingTimeAndOnWeekends() {
        val slots = mensaWeekSlots(twoWeeks, LocalDate.parse("2026-11-13"))
        assertEquals(LocalDate.parse("2026-11-12"), mensaPreselectedDate(mensaWeekSlots(twoWeeks, LocalDate.parse("2026-11-11")), LocalDateTime.parse("2026-11-11T14:00:00")))
        assertEquals(LocalDate.parse("2026-11-16"), mensaPreselectedDate(slots, LocalDateTime.parse("2026-11-13T15:00:00")))
        assertEquals(LocalDate.parse("2026-11-16"), mensaPreselectedDate(mensaWeekSlots(twoWeeks, LocalDate.parse("2026-11-14")), LocalDateTime.parse("2026-11-14T10:00:00")))
        assertEquals(LocalDate.parse("2026-11-16"), mensaPreselectedDate(mensaWeekSlots(twoWeeks, LocalDate.parse("2026-11-15")), LocalDateTime.parse("2026-11-15T10:00:00")))
        assertEquals(pickMensaDay(twoWeeks, LocalDateTime.parse("2026-11-14T10:00:00"))?.date, LocalDate.parse("2026-11-16"))
    }

    @Test
    fun fallsBackWhenNextWeekIsMissing() {
        val thisWeek = twoWeeks.take(5)
        assertEquals(LocalDate.parse("2026-11-13"), mensaPreselectedDate(mensaWeekSlots(thisWeek, LocalDate.parse("2026-11-13")), LocalDateTime.parse("2026-11-13T15:00:00")))
        assertEquals(LocalDate.parse("2026-11-13"), mensaPreselectedDate(mensaWeekSlots(thisWeek, LocalDate.parse("2026-11-14")), LocalDateTime.parse("2026-11-14T10:00:00")))
        assertNull(mensaPreselectedDate(emptyList(), LocalDateTime.parse("2026-11-11T09:00:00")))
    }

    @Test
    fun aClosedDayIsStillASlotAndCanBePreselected() {
        val days = twoWeeks.map { if (it.date == LocalDate.parse("2026-11-11")) day("2026-11-11", closed = true) else it }
        val slots = mensaWeekSlots(days, LocalDate.parse("2026-11-11"))
        assertEquals(LocalDate.parse("2026-11-11"), mensaPreselectedDate(slots, LocalDateTime.parse("2026-11-11T08:00:00")))
        assertTrue(slots[2].day!!.closed)
    }
}
