package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.CombinedSchools
import ch.fasrv.fanotes.schulnetz.GradeBook
import ch.fasrv.fanotes.schulnetz.HiddenLesson
import ch.fasrv.fanotes.schulnetz.HypotheticalGrade
import ch.fasrv.fanotes.schulnetz.PlannedAbsence

/** What one school's list files held when a screen read them. */
internal data class SchoolFiles(
    val hypothetical: List<HypotheticalGrade> = emptyList(),
    val gradeBook: GradeBook = GradeBook(),
    val hidden: List<HiddenLesson> = emptyList(),
    val planned: List<PlannedAbsence> = emptyList(),
)

/**
 * The school, or all of them together, that the lists on a screen were read from. An edit made there belongs to it,
 * whatever the app shows by the time the edit is written. A form keeps the one it was opened with.
 */
class SchoolView internal constructor(
    val together: Boolean,
    /** Slot and connection id of each school, in list order; one unless [together]. */
    internal val schools: List<Pair<String, String>>,
    /** Translates the ids of the combined view to each school's own; null for one school. */
    internal val translation: CombinedSchools?,
    internal val read: Map<String, SchoolFiles> = emptyMap(),
    /** The first connection's school when this was taken: another school there has other lists. */
    internal val listSchool: String = "",
) {
    fun sameSchools(other: SchoolView): Boolean = together == other.together && schools == other.schools && listSchool == other.listSchool

    /** The planned absences as this view showed them when it was read. */
    internal fun planned(): List<PlannedAbsence> = translation?.planned(read.mapValues { it.value.planned })
        ?: read.values.firstOrNull()?.planned.orEmpty()
}

/** The lists of [view], with the ids the screens use. */
internal class SchoolLists(
    val view: SchoolView,
    val hypothetical: List<HypotheticalGrade> = emptyList(),
    val gradeBook: GradeBook = GradeBook(),
    val hidden: List<HiddenLesson> = emptyList(),
    val planned: List<PlannedAbsence> = emptyList(),
    val colors: Map<String, String> = emptyMap(),
)
