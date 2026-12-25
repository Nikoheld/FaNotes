package ch.fasrv.fanotes.schulnetz

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The server runs the same cases in schulnetz-logic.test.mjs: both must word a notice alike. */
class GradeNoticeCasesTest {
    private fun rows(value: JsonValue?): List<SchoolGrade> = (value as JsonValue.Arr).items.map { item ->
        val row = item as JsonValue.Obj
        fun text(key: String) = (row.fields[key] as? JsonValue.Str)?.value.orEmpty()
        SchoolGrade(text("id"), text("course"), text("courseId"), "", text("title"), text("date"), (row.fields["mark"] as? JsonValue.Num)?.value?.toDouble(), 1.0, true, null, "")
    }

    @Test
    fun aChangedMarkIsAnnouncedAsAChangeAlsoWhereTheRowIdHoldsTheMark() {
        val text = checkNotNull(javaClass.getResource("/schulnetz/grade-notice-cases.json")).readText()
        val cases = ((parseJson(text) as JsonValue.Obj).fields["cases"] as JsonValue.Arr).items.map { it as JsonValue.Obj }
        assertTrue(cases.size >= 11)
        for (case in cases) {
            val name = (case.fields["name"] as JsonValue.Str).value
            val changes = matchGradeChanges(rows(case.fields["previous"]), rows(case.fields["next"]))
            assertEquals((case.fields["titles"] as JsonValue.Arr).items.map { (it as JsonValue.Str).value }, changes.map { it.title }, name)
            (case.fields["grouped"] as? JsonValue.Str)?.let { assertEquals(it.value, groupGradeChanges(changes).first().title, name) }
            for (change in changes) assertTrue(hiddenGradeTitle(change, "Mathematik").startsWith(change.title), name)
        }
    }

    @Test
    fun aGroupedOrServerTranslatedTitleOfChangedMarksKeepsItsKind() {
        fun kind(title: String) = notifyAlertKind(SchulnetzChange("grade:g1", "grade", title, ""))
        for (title in listOf("Notenänderung", "2 Notenänderungen", "Grade change", "2 grade changes")) assertEquals("grade-changed", kind(title), title)
        for (title in listOf("Neue Note", "2 neue Noten", "2 neue oder geänderte Noten", "2 new or changed grades")) assertEquals("grade-new", kind(title), title)
        assertEquals("Notenänderung in Mathematik – tippen zum Aufdecken", hiddenGradeTitle(SchulnetzChange("g", "grade", "Grade change", ""), "Mathematik"))
        assertEquals("2 Notenänderungen – tippen zum Aufdecken", hiddenGroupedGradeTitle("2 Notenänderungen", 2))
        assertEquals("2 neue oder geänderte Noten – tippen zum Aufdecken", hiddenGroupedGradeTitle("2 new or changed grades", 2))
        assertEquals("2 neue Noten – tippen zum Aufdecken", hiddenGroupedGradeTitle("2 neue Noten", 2))
    }
}
