package ch.fasrv.fanotes

import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.NthWeekday
import ch.fasrv.fanotes.desk.calendarRange
import ch.fasrv.fanotes.desk.occurrencesOn
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import kotlin.random.Random

/** The search of the calendar asks with every letter for the nearest match outside the shown days. */
class CalendarNextMatchTest {
    private val week = calendarRange("week", LocalDate.of(2026, 9, 16))
    private fun event(id: Int, start: LocalDate, recurrence: String = "none", until: LocalDate? = null) =
        CalendarEvent("e$id", "c", "Probe $id", "${start}T10:00", "${start}T11:00", allDay = false, recurrence = recurrence, recurrenceUntil = until?.toString())

    /** The plain way: day after day. */
    private fun dayByDay(events: List<CalendarEvent>, days: Long): LocalDate? {
        fun on(date: LocalDate) = date.takeIf { events.any { occurrencesOn(it, date) } }
        return (1..days).firstNotNullOfOrNull { on(week.last().plusDays(it)) } ?: (1..days).firstNotNullOfOrNull { on(week.first().minusDays(it)) }
    }

    @Test
    fun itIsTheDayThatIsFoundDayByDay() {
        val random = Random(7)
        repeat(3000) {
            val events = List(1 + random.nextInt(3)) { id ->
                val start = week.first().plusDays(random.nextLong(-500, 400))
                val kind = listOf("none", "daily", "weekly", "monthly", "yearly").random(random)
                event(id, start, kind, if (kind != "none" && random.nextBoolean()) start.plusDays(random.nextLong(700)) else null).copy(
                    recurrenceInterval = if (random.nextBoolean()) random.nextInt(2, 6) else 0,
                    recurrenceDays = if (kind == "weekly" && random.nextBoolean()) listOf(random.nextInt(7), random.nextInt(7)) else emptyList(),
                    recurrenceMonthDays = if (kind == "monthly" && random.nextBoolean()) listOf(1 + random.nextInt(31), 31) else emptyList(),
                    recurrenceNthWeekdays = if (kind == "monthly" && random.nextInt(3) == 0) listOf(NthWeekday(listOf(1, 2, 5, -1, -2).random(random), random.nextInt(7))) else emptyList(),
                    exceptionDates = List(random.nextInt(6)) { week.first().plusDays(random.nextLong(-30, 30)).toString() },
                )
            }
            val wanted = dayByDay(events, 520)
            val found = nextCalendarMatch(events, week)?.first
            // The plain way looks 520 days far. One farther ahead comes before one that is over, one farther back is better than none.
            if (found != null && found > week.last().plusDays(520)) assertTrue("$events", (wanted == null || wanted < week.first()) && events.any { occurrencesOn(it, found) })
            else if (found != null && found < week.first().minusDays(520)) assertTrue("$events", wanted == null && events.any { occurrencesOn(it, found) })
            else assertEquals("$events", wanted, found)
        }
    }

    @Test
    fun aMatchYearsAwayIsFoundAndALetterStaysQuick() {
        assertEquals("2031-05-04", nextCalendarMatch(listOf(event(1, LocalDate.of(2031, 5, 4))), week)?.first.toString())
        assertEquals("2020-02-29", nextCalendarMatch(listOf(event(1, LocalDate.of(2012, 2, 29), "yearly", LocalDate.of(2020, 12, 31))), week)?.first.toString())
        fun took(name: String, events: List<CalendarEvent>, run: (List<CalendarEvent>) -> Unit): Long = (1..5).minOf { val from = System.nanoTime(); run(events); (System.nanoTime() - from) / 1000 }.also { println("MEASURED $name: $it us") }
        val cases = mapOf(
            "2000 single" to List(2000) { event(it, week.first().plusDays((if (it % 2 == 0) 1 else -1) * (10L + it % 600))) },
            "2000 single, more than two years away" to List(2000) { event(it, week.first().plusDays((if (it % 2 == 0) 1 else -1) * (800L + it))) },
            "2000 series that ended" to List(2000) { event(it, week.first().minusDays(900L + it % 300), listOf("daily", "weekly", "monthly", "yearly")[it % 4], LocalDate.of(2026, 6, 1)) },
        )
        // Day by day the last one took seconds.
        for ((name, events) in cases) assertTrue(name, took(name, events) { nextCalendarMatch(it, week) } < 250_000)
    }
}
