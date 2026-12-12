package ch.fasrv.fanotes.schulnetz

import java.io.File
import java.time.LocalDate
import java.time.ZoneId
import kotlin.test.*

/**
 * The same synthetic grades pages and the same expected stars and change ids as fanotes-site/year-read.test.mjs.
 * If the server and the phone build different ids, one star is announced twice.
 */
class SharedStarFixtureTest {
    private val dir = listOf("src/test/resources/schulnetz", "android/core/src/test/resources/schulnetz", "core/src/test/resources/schulnetz").map(::File).first { it.isDirectory }
    private val expected = File(dir, "unreleased-stars.expected.json").readText()

    private fun section(name: String): String {
        val start = expected.indexOf("\"$name\": {")
        val end = expected.indexOf("\n  }", start)
        return expected.substring(start, end)
    }

    private fun check(name: String) {
        val text = section(name)
        val page = File(dir, Regex("\"page\": \"([^\"]+)\"").find(text)!!.groupValues[1]).readText()
        val entries = Regex("""\{ "courseId": "([^"]*)", "title": "([^"]*)", "date": "([^"]*)" \}""").findAll(text).map { Triple(it.groupValues[1], it.groupValues[2], it.groupValues[3]) }.toList()
        val ids = Regex("\"(unreleased:[^\"]*)\"").findAll(text).map { it.groupValues[1] }.toList()
        val scan = scanGradesPageAny(page)
        assertEquals(entries, scan.unreleased.map { Triple(it.courseId, it.title, it.date) }, name)
        assertEquals(Regex("\"marks\": (\\d+)").find(text)!!.groupValues[1].toInt(), scan.grades.count { it.mark != null }, "$name marks")
        assertEquals(Regex("\"rowsWithoutMark\": (\\d+)").find(text)!!.groupValues[1].toInt(), scan.grades.count { it.mark == null }, "$name rows without a mark")
        val zone = ZoneId.of("Europe/Zurich")
        val before = SchulnetzSnapshot(fetchedAt = "x", grades = scan.grades, unreleasedGrades = emptyList())
        val after = before.copy(fetchedAt = "y", unreleasedGrades = scan.unreleased)
        val changes = diffSnapshots(before, after, NotifySettings(), LocalDate.of(2026, 11, 20), LocalDate.of(2026, 11, 20).atTime(10, 0).atZone(zone))
            .filter { isUnreleasedChange(it) }
        assertEquals(ids, changes.map { it.id }, "$name change ids")
    }

    @Test fun rowsLayoutBuildsTheServersEntriesAndIds() = check("rows")
    @Test fun courseTableLayoutBuildsTheServersEntriesAndIds() = check("courses")

    @Test fun theStarsChangeNoGradeOfEitherLayout() {
        for (name in listOf("unreleased-stars-rows.html", "unreleased-stars-courses.html")) {
            val page = File(dir, name).readText()
            val plain = scanGradesPageAny(page.replace(Regex("""\s*<sup>\*</sup>"""), "").replace(" *</td>", "</td>").replace(">*</td>", "></td>").replace("Mündlich *", "Mündlich"))
            val scan = scanGradesPageAny(page)
            assertEquals(plain.grades.map { it.id to it.mark }, scan.grades.map { it.id to it.mark }, name)
        }
    }
}
