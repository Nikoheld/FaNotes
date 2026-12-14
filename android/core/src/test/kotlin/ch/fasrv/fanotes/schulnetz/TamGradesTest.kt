package ch.fasrv.fanotes.schulnetz

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class TamGradesTest {
    private fun fixture(name: String): String =
        requireNotNull(javaClass.classLoader.getResource("tam/$name")) { name }.readText()

    private val math = TamCourse("1234567", "Mathematik (ABC12a)", "MAT")

    @Test fun courseListsAndTheEmptyPeriod() {
        val courses = parseTamCourses(fixture("courses.json"))
        assertEquals(listOf(TamCourse("1234567", "Mathematik (ABC12a)", "MAT"), TamCourse("1234568", "Deutsch (ABC12a)", "DEU")), courses)
        assertEquals(emptyList(), parseTamCourses(fixture("courses-none.json")))
        assertNull(parseTamCourses("<html>x</html>"))
        assertEquals(listOf("periodId" to "85", "view" to "list"), tamCoursesForm("85"))
    }

    @Test fun marksPointsAndTheAverageOfACourse() {
        val grades = parseTamGrades(fixture("grades-bmz.json"), "bmz", math)!!
        // Two marks plus the duplicate row; the points row and the Schnitt row are no grades.
        assertEquals(3, grades.size)
        val first = grades[0]
        assertEquals("MAT", first.course)
        assertEquals("Mathematik", first.subject)
        assertEquals("bmz:1234567", first.courseId)
        assertEquals("2026-09-07", first.date)
        assertEquals(4.5, first.mark)
        assertEquals(1.0, first.weight)
        // The points become the comment of the row with the same title and date.
        assertEquals("18.5 Punkte", first.comment)
        assertEquals(4.667, first.courseGrade)
        assertEquals(2.0, grades[1].weight)
        assertTrue(grades.all { it.courseGrade == 4.667 })
        // Exact duplicates get different ids, and the id does not depend on the mark.
        assertEquals(3, grades.map { it.id }.toSet().size)
        val changed = parseTamGrades(fixture("grades-bmz.json").replace("\"4.5\"", "\"5.5\""), "bmz", math)!!
        assertEquals(grades.map { it.id }, changed.map { it.id })
        // The same rows at another school do not meet.
        assertNotEquals(grades[0].id, parseTamGrades(fixture("grades-bmz.json"), "tbz", math)!![0].id)
    }

    @Test fun fractionWeightsEmptyValuesStrokedAndTextMarks() {
        val grades = parseTamGrades(fixture("grades-tbz.json"), "tbz", TamCourse("9", "Beispielfach (ABC 12a)", "ABC d"))!!
        assertEquals("Beispielfach", grades[0].subject)
        assertEquals(0.35, grades[0].weight)
        assertEquals(4.875, grades[0].mark)
        assertNull(grades[0].courseGrade)
        // A mark waiting for its value is kept with no mark; the weight "0,45" has a comma.
        assertNull(grades[1].mark)
        assertEquals(0.45, grades[1].weight)
        // A stroked row does not count.
        assertEquals(0.0, grades[2].weight)
        assertEquals("zählt nicht", grades[2].comment)
        // Other text is a comment; a points row without its mark row is dropped.
        assertNull(grades[3].mark)
        assertEquals("dispensiert", grades[3].comment)
        assertEquals(4, grades.size)
        assertEquals(0, parseTamGrades(fixture("grades-empty.json"), "tbz", math)!!.size)
        assertNull(parseTamGrades("""{"status":0}""", "tbz", math))
    }

    @Test fun waitingAndStrokedRowsSurviveStorageAndDoNotMakeNotices() {
        val grades = parseTamGrades(fixture("grades-tbz.json"), "tbz", math)!!
        val snapshot = SchulnetzSnapshot(fetchedAt = "2026-11-16T06:00:00Z", grades = grades)
        val back = parseNormalizedSnapshot(snapshot.toNormalizedJson())!!
        assertNull(back.grades[1].mark)
        assertEquals(0.0, back.grades[2].weight)
        assertEquals(3.5, back.grades[2].mark)
        assertEquals(grades.map { it.id }, back.grades.map { it.id })
        // The summary does not divide by a zero weight, and a null mark is no mark.
        val summary = courseSummaries(back.grades)
        assertEquals(1, summary.size)
        assertFalse(summary.single().average?.isNaN() == true)
        // A first read of a mark that is still empty is no "new grade".
        val none = SchulnetzSnapshot(fetchedAt = "2026-11-15T06:00:00Z")
        val changes = diffSnapshots(none, snapshot)
        assertTrue(changes.none { it.category == "grade" && it.body.contains("Referat") }, changes.toString())
        assertNotNull(changes)
    }
}
