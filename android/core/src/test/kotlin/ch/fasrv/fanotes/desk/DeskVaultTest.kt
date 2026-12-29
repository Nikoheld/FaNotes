package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class DeskVaultTest {
    @Test
    fun homeworkRoundTripsTheDesktopMarker() {
        val document = HomeworkDocument(
            listOf(HomeworkTask("a", "Lesen", subject = "Deutsch", dueDate = "2026-10-20", kind = "homework")),
        )
        val text = serializeHomeworkMarkdown(document)
        val parsed = parseHomeworkMarkdown(text)
        assertEquals("Lesen", parsed.tasks.single().title)
        assertEquals("Deutsch", parsed.tasks.single().subject)
        assertEquals("2026-10-20", parsed.tasks.single().dueDate)
        val copied = appendSchoolAssignment(parsed, "Seite 12", "Mathematik", "2026-11-06", "Aufgaben 1–3", "schulnetz-synthetic", "2026-11-04T12:00:00Z")
        assertEquals("schulnetz-synthetic", copied!!.tasks.last().id)
        assertEquals("Seite 12", copied.tasks.last().title)
        assertEquals(1, parsed.tasks.size)
        val again = appendSchoolAssignment(copied, "Seite 12", "Mathematik", "2026-11-06", "Aufgaben 1–3", "schulnetz-other", "2026-11-04T12:00:00Z")
        assertEquals(null, again)
        val stored = parseHomeworkMarkdown(serializeHomeworkMarkdown(copied))
        assertEquals("schulnetz-synthetic", stored.tasks.last().id)
        assertEquals("Lesen", stored.tasks.first().title)
    }

    /** What a power cut leaves of the file is no empty list: a task written into it would go up over the whole list. */
    @Test
    fun aListOfZerosIsNotReadAndNotReplaced() {
        val whole = serializeHomeworkMarkdown(HomeworkDocument(listOf(HomeworkTask("h1", "Lesen")))) to serializeCalendarMarkdown(emptyCalendar())
        for ((text, load) in listOf<Pair<String, (String) -> NoteMarkdownLoad<*>>>(whole.first to ::loadHomeworkMarkdown, whole.second to ::loadCalendarMarkdown)) {
            for (left in listOf(0, 12, text.length)) {
                val damaged = text.take(left) + "\u0000".repeat(400)
                assertTrue(load(damaged) is NoteMarkdownLoad.Unreadable, "$left characters are left")
                assertFalse(managedNoteAllowsReplace(damaged, load))
            }
            assertTrue(load(text) is NoteMarkdownLoad.Ready)
            assertTrue(load(text + "\u0000") is NoteMarkdownLoad.Ready)
        }
    }

    @Test
    fun calendarKeepsAnAllDayEvent() {
        val document = emptyCalendar().copy(
            events = listOf(CalendarEvent("e1", "school", "Probe", "2026-10-21", "2026-10-21")),
        )
        val parsed = parseCalendarMarkdown(serializeCalendarMarkdown(document))
        assertEquals("Probe", parsed.events.single().title)
        assertEquals("school", parsed.events.single().calendarId)
        val broken = "<!-- fanotes-calendar-v1\n{not json"
        assertTrue(loadCalendarMarkdown(broken) is NoteMarkdownLoad.Unreadable)
        assertFalse(managedNoteAllowsReplace(broken, ::loadCalendarMarkdown))
        assertTrue(managedNoteAllowsReplace(null, ::loadCalendarMarkdown))
        assertTrue(loadHomeworkMarkdown("<!-- fanotes-homework-v1\n{") is NoteMarkdownLoad.Unreadable)
        assertTrue(loadCalendarMarkdown("") is NoteMarkdownLoad.Ready)
        assertTrue(occurrencesOn(parsed.events.single().copy(recurrence = "weekly"), java.time.LocalDate.parse("2026-10-28")))
        assertTrue(!occurrencesOn(parsed.events.single().copy(recurrence = "weekly"), java.time.LocalDate.parse("2026-10-22")))
    }

    @Test
    fun flashcardsComeFromLernfragenAndRememberAReview() {
        val markdown = """
            ## Lernfragen
            <details><summary>Was ist 2+2?</summary>4</details>
        """.trimIndent()
        val cards = cardsFromMarkdown(markdown, "2026-10-14")
        assertEquals("Was ist 2+2?", cards.single().front)
        val reviewed = applyReview(markdown, cards.single().id, "good", "2026-10-14")
        val again = cardsFromMarkdown(reviewed, "2026-10-14")
        assertTrue(again.single().due > "2026-10-14")
        val withNew = reviewed.replace(
            "## Lernfragen",
            "## Lernfragen\n<details><summary>Was ist 1?</summary>Eins</details>",
        )
        val both = cardsFromMarkdown(withNew, "2026-10-14")
        assertEquals(2, both.map { it.id }.toSet().size)
        val kept = both.single { it.front == "Was ist 2+2?" }
        val fresh = both.single { it.front == "Was ist 1?" }
        assertTrue(kept.due > "2026-10-14")
        assertEquals(0, fresh.reps)
        val reviewedFresh = applyReview(withNew, fresh.id, "easy", "2026-10-14")
        val after = cardsFromMarkdown(reviewedFresh, "2026-10-14")
        assertEquals(1, after.single { it.front == "Was ist 2+2?" }.reps)
        assertEquals(1, after.single { it.front == "Was ist 1?" }.reps)
    }

    @Test
    fun searchSkipsMarkersAndCountsWords() {
        val hits = searchVault(listOf("Notes/A.md" to "Hallo Welt\n<!-- fanotes-ink:abc -->\n"), "welt")
        assertEquals(1, hits.single().line)
        assertEquals("A", hits.single().title)
        assertEquals(1, hits.single().matches)
        val named = searchVault(listOf("Faecher/Welt.md" to "Hallo"), "welt")
        assertEquals("Dateiname · Faecher/Welt.md", named.single().text)
        val pdf = searchVault(listOf("Faecher/Skript.pdf" to ""), "skript")
        assertEquals("PDF · Faecher/Skript.pdf", pdf.single().text)
        assertEquals("Skript", pdf.single().title)
        val counted = searchVault(listOf("Notes/A.md" to "Welt und noch Welt"), "welt")
        assertEquals(2, counted.single().matches)
        assertEquals(1, counted.single().line)
        assertEquals(2, wordCount("Zwei wörter <!-- fanotes-ink:abc -->"))
        assertEquals(2, statusWordCount("Zwei wörter <!-- fanotes-ink:abc -->"))
        assertEquals(0, statusWordCount("<!-- fanotes-worksheet:blatt -->"))
        val inspector = inspectorDocument("# Titel\n\n**Hallo**-Welt <!-- fanotes-ink:abc -->")
        assertEquals(3, inspector.words)
        assertEquals(1, inspectorDocument("").readingMinutes)
        assertEquals(2, inspectorDocument("wort ".repeat(211)).readingMinutes)
        assertEquals(10, outlineIndentDp(1))
        assertEquals(22, outlineIndentDp(2))
        assertEquals(36, INSPECTOR_HEADER_DP)
        assertEquals(27, INSPECTOR_TAB_DP)
        assertEquals(26, INSPECTOR_OUTLINE_DP)
        assertEquals(8, INSPECTOR_STAT_RADIUS_DP)
        assertEquals(0.07f, INSPECTOR_HEADING_TRACKING)
        assertEquals(650, INSPECTOR_VALUE_WEIGHT)
    }

    @Test
    fun tasksWikilinksAndBooksParse() {
        assertEquals(listOf("Andere"), wikiTargets("Siehe [[Andere#Kapitel|hier]]"))
        val toggled = toggleTask("- [ ] Offen\n- [x] Fertig", 0)
        assertTrue(toggled.startsWith("- [x]"))
        val books = parseSubjectBooks("""{"version":1,"books":[{"subjectPath":"Schule","bookPath":"Schule/Buch.pdf","lastPage":3}]}""")
        assertEquals(3, books.single().lastPage)
        val day = java.time.LocalDate.parse("2026-10-14")
        assertEquals("14.10.2026", formatNoteDate("DD.MM.YYYY", day))
        assertEquals("26", formatNoteDate("YY", day))
        assertEquals("Eingang", defaultNoteParent(null, setOf("Eingang", "Schule")))
        assertEquals("", defaultNoteParent(null, setOf("Schule")))
        assertEquals("", defaultNoteParent("", setOf("Eingang")))
        assertEquals("Schule", defaultNoteParent("Schule", setOf("Eingang", "Schule")))
        assertEquals("", defaultNoteParent("Fehlt", setOf("Eingang")))
        assertEquals("Schule/Mathe", pdfNoteImportParent("Schule/Mathe", "Eingang"))
        assertEquals("Eingang", pdfNoteImportParent(null, "Eingang"))
        assertEquals("Eingang", pdfNoteImportParent("  ", "Eingang"))
        assertEquals("PDF „Algebra“ ist jetzt eine Notiz.", pdfNoteImportMessage("Schule/Algebra.pdf"))
    }

    @Test
    fun worksheetTextWrapsInsideTheCard() {
        assertEquals(listOf("hello", "world"), wrapBoxLines("hello world", 5))
        assertEquals(listOf("abcd", "efgh", "ij"), wrapBoxLines("abcdefghij", 4))
        assertEquals(listOf("one", "two"), wrapBoxLines("one\ntwo", 20))
        assertEquals(listOf(""), wrapBoxLines("", 8))
        assertTrue(worksheetCharsPerLine(400f, 16f, 1f) > worksheetCharsPerLine(80f, 16f, 1f))
        assertTrue(worksheetCardHeightPx("eine lange antwort die umbrechen muss", 80f, 16f, 1f) > worksheetCardHeightPx("kurz", 80f, 16f, 1f))
    }
}
