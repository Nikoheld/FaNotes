package ch.fasrv.fanotes.desk

import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class DeskVaultManagedNotesTest {
    @Test
    fun locatorSkipsAnArrowInsideAJsonString() {
        val source = "x\n<!-- fanotes-calendar-v1\n{\"a\":\"p --> q\"}\n-->\nrest"
        val block = assertNotNull(locateEmbeddedJsonComment(source, "<!-- fanotes-calendar-v1"))
        assertEquals("{\"a\":\"p --> q\"}", source.substring(block.jsonStart, block.jsonEnd))
        assertEquals("\nrest", source.substring(block.end))
        assertNull(locateEmbeddedJsonComment("<!-- fanotes-calendar-v1\n{\"a\":1", "<!-- fanotes-calendar-v1"))
        assertNull(locateEmbeddedJsonComment("<!-- fanotes-calendar-v1\n{\"a\":1} nope", "<!-- fanotes-calendar-v1"))
    }

    @Test
    fun homeworkWithAnArrowInATitleStaysReadable() {
        val document = HomeworkDocument(listOf(HomeworkTask("a", "A --> B lernen", notes = "x\ty")))
        val loaded = loadHomeworkMarkdown(serializeHomeworkMarkdown(document))
        val ready = assertNotNull(loaded as? NoteMarkdownLoad.Ready)
        assertEquals("A --> B lernen", ready.document.tasks.single().title)
        assertEquals("x\ty", ready.document.tasks.single().notes)
    }

    @Test
    fun calendarWithAnArrowInATitleStaysReadable() {
        val event = CalendarEvent("e1", "school", "H2 --> H2O", "2026-10-21", "2026-10-21", location = "Raum\t3")
        val text = serializeCalendarMarkdown(emptyCalendar().copy(events = listOf(event)))
        val ready = assertNotNull(loadCalendarMarkdown(text) as? NoteMarkdownLoad.Ready)
        assertEquals("H2 --> H2O", ready.document.events.single().title)
        assertEquals("Raum\t3", ready.document.events.single().location)
        // The desktop and plain comment scanners stop at the first "-->": the only one must be the block's end.
        assertEquals(1, Regex("-->").findAll(text).count())
    }

    @Test
    fun calendarKeepsTheDesktopRecurrenceFields() {
        val text = """
            <!-- fanotes-calendar-v1
            {"version":1,"calendars":[{"id":"school","name":"Schule","color":"#3d8bfd","visible":true}],
            "events":[{"id":"e1","calendarId":"school","title":"Chor","recurrenceInterval":2,"recurrenceDays":[3,1],
            "start":"2026-10-21T10:00","end":"2026-10-21T11:00","allDay":false,"location":"","notes":"","notePath":"",
            "recurrence":"weekly","recurrenceUntil":null,"exceptionDates":[]},
            {"id":"e2","calendarId":"school","title":"Miete","recurrenceMonthDays":[15,31],"start":"2026-10-15","end":"2026-10-15",
            "allDay":true,"recurrence":"monthly"}]}
            -->
        """.trimIndent()
        val first = (loadCalendarMarkdown(text) as NoteMarkdownLoad.Ready).document
        assertEquals(2, first.events[0].recurrenceInterval)
        assertEquals(listOf(1, 3), first.events[0].recurrenceDays)
        assertEquals(listOf(15, 31), first.events[1].recurrenceMonthDays)
        val again = (loadCalendarMarkdown(serializeCalendarMarkdown(first)) as NoteMarkdownLoad.Ready).document
        assertEquals(first.events, again.events)
    }

    @Test
    fun everyOtherWeekShowsEveryOtherWeek() {
        val event = CalendarEvent("e", "school", "Chor", "2026-10-21", "2026-10-21", recurrence = "weekly", recurrenceInterval = 2)
        assertTrue(occurrencesOn(event, LocalDate.parse("2026-11-04")))
        assertTrue(!occurrencesOn(event, LocalDate.parse("2026-10-28")))
        assertTrue(!occurrencesOn(event, LocalDate.parse("2026-11-11")))
    }

    @Test
    fun weeklyWeekdaysAndMonthDaysFollowTheDesktop() {
        // 2026-10-21 is a Wednesday. Monday (1) and Friday (5): the Monday of that week is before the start, so it begins a week later.
        val weekly = CalendarEvent("e", "c", "t", "2026-10-21", "2026-10-21", recurrence = "weekly", recurrenceDays = listOf(1, 5))
        assertTrue(!occurrencesOn(weekly, LocalDate.parse("2026-10-19")))
        assertTrue(occurrencesOn(weekly, LocalDate.parse("2026-10-23")))
        assertTrue(occurrencesOn(weekly, LocalDate.parse("2026-10-26")))
        assertTrue(!occurrencesOn(weekly, LocalDate.parse("2026-10-21")))
        val monthly = CalendarEvent("m", "c", "t", "2026-10-15", "2026-10-15", recurrence = "monthly", recurrenceMonthDays = listOf(31))
        assertTrue(occurrencesOn(monthly, LocalDate.parse("2026-10-31")))
        assertTrue(occurrencesOn(monthly, LocalDate.parse("2026-11-30")))
        assertTrue(occurrencesOn(monthly, LocalDate.parse("2027-02-28")))
        assertTrue(!occurrencesOn(monthly, LocalDate.parse("2026-11-29")))
    }

    @Test
    fun aMonthlyEventOnThe31stFallsOnTheLastDayOfShortMonths() {
        val event = CalendarEvent("e", "c", "t", "2026-01-31", "2026-01-31", recurrence = "monthly")
        assertTrue(occurrencesOn(event, LocalDate.parse("2026-02-28")))
        assertTrue(occurrencesOn(event, LocalDate.parse("2026-03-31")))
        assertTrue(!occurrencesOn(event, LocalDate.parse("2026-02-27")))
    }

    @Test
    fun cardsWithAnArrowSurviveAReview() {
        val markdown = "## Lernfragen\n<details><summary>A --> B?</summary>ja</details>\n"
        val card = cardsFromMarkdown(markdown, "2026-10-14").single()
        val reviewed = applyReview(markdown, card.id, "good", "2026-10-14")
        val reviewedAgain = applyReview(reviewed, card.id, "good", "2026-10-14")
        assertEquals(1, Regex("fanotes-cards-v1").findAll(reviewedAgain).count())
        assertEquals("A --> B?", cardsFromMarkdown(reviewedAgain, "2026-10-14").single().front)
        val block = reviewedAgain.substring(reviewedAgain.indexOf("fanotes-cards-v1"))
        assertEquals(1, Regex("-->").findAll(block).count())
        assertTrue(!reviewedAgain.contains("\"cards\": [\n{\"id\":\"") || reviewedAgain.trimEnd().endsWith("-->"))
    }

    @Test
    fun aReviewNeverRewritesACardsBlockThatDoesNotParse() {
        val broken = "## Lernfragen\n<details><summary>A?</summary>ja</details>\n<!-- fanotes-cards-v1\n{\"cards\": [{\"id\":\"x\",\"front\":\"A?\",\"reps\":4,\n-->\n"
        assertTrue(storedCardsUnreadable(broken))
        val card = cardsFromMarkdown(broken, "2026-10-14").first()
        assertEquals(broken, applyReview(broken, card.id, "good", "2026-10-14"))
        val badJson = "<!-- fanotes-cards-v1\n{\"cards\": [,]}\n-->\n"
        assertTrue(storedCardsUnreadable(badJson))
        val fine = "## Lernfragen\n<details><summary>A?</summary>ja</details>\n"
        assertTrue(!storedCardsUnreadable(fine))
    }
}

class SubjectBookRoundTripTest {
    @Test
    fun aFanoteBookSurvivesASave() {
        val stored = """{"version":1,"books":[{"subjectPath":"Mathe","bookPath":"Buecher/Mathe.fanote","lastPage":4},
            {"subjectPath":"Physik","bookPath":"Buecher/Physik.pdf","lastPage":2},
            {"subjectPath":"Hack","bookPath":"../x.pdf","lastPage":1}]}"""
        val books = parseSubjectBooks(stored)
        assertEquals(listOf("Mathe", "Physik"), books.map { it.subjectPath })
        val again = parseSubjectBooks(serializeSubjectBooks(books))
        assertEquals(books, again)
        val attached = attachSubjectBook(books, "Chemie", "Buecher/Chemie.fanote")
        assertEquals("Buecher/Chemie.fanote", attached.last().bookPath)
    }
}

class ToggleTaskTest {
    @Test
    fun theCheckboxIsFlippedNotALaterBracketInTheText() {
        assertEquals("- [ ] mit [ ] im Text", toggleTask("- [x] mit [ ] im Text", 0))
        assertEquals("- [x] mit [ ] im Text", toggleTask("- [ ] mit [ ] im Text", 0))
        assertEquals("a\n  * [X] b", toggleTask("a\n  * [ ] b", 1).replace("[x]", "[X]"))
    }
}
